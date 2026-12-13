import type {
  BasicTmdbResult,
  EnrichedMedia,
  MediaType,
} from "../types/index.js";
import {
  EMBEDDING_API_KEY,
  EMBEDDING_API_URL,
  EMBEDDING_DIMENSIONS,
} from "../config.js";
import { isDatabaseEnabled } from "../db/index.js";
import {
  findNearestMediaEmbeddings,
  upsertMediaEmbedding,
} from "../db/repositories.js";
import { mapSettledLimit } from "../utils/concurrency.js";
import { childLogger } from "../utils/logger.js";
import { groqEmbed } from "./llm/groq.js";

const log = childLogger("embeddings");

const EMBEDDING_RATE_LIMIT_COOLDOWN_MS = 5 * 60 * 1_000;

let embeddingModelUnavailable = false;
let rateLimitedUntil = 0;

export function isEmbeddingsConfigured(): boolean {
  if (embeddingModelUnavailable || !EMBEDDING_API_URL) return false;
  if (Date.now() < rateLimitedUntil) return false;
  if (EMBEDDING_API_URL.includes("googleapis.com") && !EMBEDDING_API_KEY) {
    return false;
  }
  return true;
}

function isModelUnavailableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /does not exist|do not have access|model_not_found|not configured/i.test(
    message
  );
}

function isRateLimitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /429|rate limit/i.test(message);
}

function handleEmbeddingError(error: unknown): void {
  if (!embeddingModelUnavailable && isModelUnavailableError(error)) {
    embeddingModelUnavailable = true;
    log.warn(
      { err: error instanceof Error ? error.message : String(error) },
      "Configured embedding model is unavailable; disabling semantic indexing/fallback for this process"
    );
    return;
  }

  if (isRateLimitError(error)) {
    const now = Date.now();
    if (now >= rateLimitedUntil) {
      log.warn(
        { cooldownSeconds: EMBEDDING_RATE_LIMIT_COOLDOWN_MS / 1000 },
        "Embedding API rate-limited (429); pausing embedding requests temporarily"
      );
    }
    rateLimitedUntil = now + EMBEDDING_RATE_LIMIT_COOLDOWN_MS;
  }
}

/** Resets in-memory embedding circuit breakers (for unit tests). */
export function resetEmbeddingStateForTests(): void {
  embeddingModelUnavailable = false;
  rateLimitedUntil = 0;
}

function buildEmbeddingText(item: BasicTmdbResult | EnrichedMedia): string {
  const parts: string[] = [
    item.title,
    item.overview || "",
    ...(item.genres || []),
    item.release_date || "",
  ];
  return parts.filter(Boolean).join("\n");
}

function toBasicResult(
  row: Awaited<ReturnType<typeof findNearestMediaEmbeddings>>[number]
): BasicTmdbResult {
  return {
    id: row.tmdbId,
    title: row.title,
    media_type: row.mediaType,
    overview: row.overview || "",
    release_date: row.releaseDate || "",
    poster_path: row.posterPath || null,
    vote_average: row.voteAverage ? Number(row.voteAverage) : 0,
    original_language: row.originalLanguage || "",
    genres: row.genres || [],
  };
}

export async function indexMediaEmbeddings(
  items: (BasicTmdbResult | EnrichedMedia)[],
  source = "search"
): Promise<void> {
  if (!isDatabaseEnabled() || !isEmbeddingsConfigured()) return;
  if (!items.length) return;

  const unique = Array.from(
    new Map(
      items.map((item) => [`${item.media_type}:${item.id}`, item])
    ).values()
  ).slice(0, 12);

  const settled = await mapSettledLimit(unique, async (item) => {
    if (!isEmbeddingsConfigured()) return;

    let embedding: number[];
    try {
      embedding = await groqEmbed(buildEmbeddingText(item), {
        label: "indexMediaEmbeddings",
      });
    } catch (error) {
      handleEmbeddingError(error);
      throw error;
    }

    if (embedding.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `Unexpected embedding dimension ${embedding.length} (expected ${EMBEDDING_DIMENSIONS})`
      );
    }

    await upsertMediaEmbedding({
      tmdbId: item.id,
      mediaType: item.media_type,
      title: item.title,
      overview: item.overview || null,
      releaseDate: item.release_date || null,
      posterPath: item.poster_path || null,
      voteAverage:
        typeof item.vote_average === "number"
          ? item.vote_average.toFixed(2)
          : null,
      originalLanguage: item.original_language || null,
      genres: item.genres || [],
      embedding,
      source,
      updatedAt: new Date(),
    });
  });

  const failures = settled.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected"
  );
  if (failures.length > 0) {
    for (const failure of failures) {
      handleEmbeddingError(failure.reason);
    }
    log.debug(
      { failed: failures.length, attempted: unique.length },
      "Some media embeddings failed to index"
    );
  }
}

export async function semanticSearchByQuery(
  query: string,
  options: {
    mediaType?: MediaType;
    languages?: string[];
    limit?: number;
    minSimilarity?: number;
  } = {}
): Promise<BasicTmdbResult[]> {
  if (!isDatabaseEnabled() || !isEmbeddingsConfigured()) return [];
  if (!query.trim()) return [];

  try {
    const embedding = await groqEmbed(query, {
      label: "semanticSearchByQuery",
    });
    if (embedding.length !== EMBEDDING_DIMENSIONS) {
      return [];
    }
    const rows = await findNearestMediaEmbeddings(embedding, options);
    return rows.map(toBasicResult);
  } catch (error) {
    handleEmbeddingError(error);
    log.warn({ err: String(error) }, "Semantic search fallback failed");
    return [];
  }
}
