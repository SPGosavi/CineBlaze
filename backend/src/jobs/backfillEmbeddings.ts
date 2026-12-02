import { PROVIDERS, TMDB_API_KEY } from "../config.js";
import { closeDatabase, isDatabaseEnabled } from "../db/index.js";
import { closeCache } from "../cache/index.js";
import { getPopularQueries } from "../db/repositories.js";
import { findMovies } from "../controllers/searchController.js";
import {
  loadTrendingAll,
  loadTrendingIndian,
  loadTrendingPlatform,
} from "../controllers/trendingController.js";
import {
  indexMediaEmbeddings,
  isEmbeddingsConfigured,
} from "../services/embeddingService.js";
import { fetchTmdb, formatBasicTmdbResult } from "../services/tmdbService.js";
import { sleep } from "../utils/retry.js";
import { childLogger } from "../utils/logger.js";
import type {
  BasicTmdbResult,
  EnrichedMedia,
  FindMoviesRequest,
  MediaType,
  MoviesResponse,
} from "../types/index.js";
import type { Request, Response } from "express";
import { fileURLToPath } from "node:url";

const log = childLogger("jobs:embed-backfill");

class MockResponse {
  public statusCode = 200;
  public payload: unknown = null;
  public headers = new Map<string, string>();

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  setHeader(name: string, value: string): this {
    this.headers.set(name.toLowerCase(), value);
    return this;
  }

  json(payload: unknown): this {
    this.payload = payload;
    return this;
  }

  end(): this {
    return this;
  }
}

function parseArgNumber(flag: string, fallback: number): number {
  const index = process.argv.indexOf(flag);
  if (index === -1) return fallback;
  const value = Number(process.argv[index + 1]);
  if (!Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

function parseArgString(flag: string, fallback: string): string {
  const index = process.argv.indexOf(flag);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value ? value.trim() : fallback;
}

function uniqueByMedia(
  items: (BasicTmdbResult | EnrichedMedia)[]
): (BasicTmdbResult | EnrichedMedia)[] {
  const seen = new Set<string>();
  const output: (BasicTmdbResult | EnrichedMedia)[] = [];
  for (const item of items) {
    const key = `${item.media_type}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(item);
  }
  return output;
}

async function loadRegionalDiscoverCatalog(
  languages: string[],
  pages: number
): Promise<BasicTmdbResult[]> {
  if (pages <= 0 || languages.length === 0) return [];
  const collected: BasicTmdbResult[] = [];

  for (const lang of languages) {
    for (const mediaType of ["movie", "tv"] as MediaType[]) {
      for (let page = 1; page <= pages; page++) {
        try {
          const url = `https://api.themoviedb.org/3/discover/${mediaType}?api_key=${TMDB_API_KEY}&with_original_language=${encodeURIComponent(lang)}&sort_by=popularity.desc&page=${page}`;
          const data = await fetchTmdb(url);
          const formatted = (data.results || [])
            .map((item) => formatBasicTmdbResult(item, mediaType))
            .filter((item): item is BasicTmdbResult => item !== null);
          collected.push(...formatted);
        } catch (error) {
          log.warn(
            { lang, mediaType, page, err: (error as Error).message },
            "Regional discover seed page failed"
          );
        }
      }
    }
  }

  return collected;
}

function asMovies(payload: unknown): EnrichedMedia[] {
  if (!payload || typeof payload !== "object") return [];
  const bag = payload as MoviesResponse;
  return Array.isArray(bag.movies) ? bag.movies : [];
}

async function runAiQuery(query: string): Promise<EnrichedMedia[]> {
  const req = {
    body: { description: query, mode: "ai" } satisfies FindMoviesRequest,
    user: null,
  } as unknown as Request;

  const res = new MockResponse() as unknown as Response;
  await findMovies(req, res);

  const response = res as unknown as MockResponse;
  if (response.statusCode >= 400) {
    log.warn(
      { query, statusCode: response.statusCode },
      "Popular query failed"
    );
    return [];
  }

  return asMovies(response.payload);
}

export async function backfillEmbeddings(): Promise<void> {
  if (!isDatabaseEnabled()) {
    log.warn("Database not configured; embedding backfill skipped");
    return;
  }
  if (!isEmbeddingsConfigured()) {
    log.warn(
      "Embedding provider not configured (set GEMINI_API_KEY or EMBEDDING_API_URL); backfill skipped"
    );
    return;
  }

  const maxItems = parseArgNumber("--max-items", 500);
  const popularLimit = parseArgNumber("--popular-limit", 40);
  const popularOffset = parseArgNumber("--popular-offset", 0);
  const discoverPages = parseArgNumber("--discover-pages", 2);
  const delayMs = parseArgNumber("--delay-ms", 200);
  const languages = parseArgString("--languages", "hi,ta,te,ml,mr,ko,en")
    .split(",")
    .map((l) => l.trim().toLowerCase())
    .filter(Boolean);

  const startedAt = Date.now();
  const pool: (BasicTmdbResult | EnrichedMedia)[] = [];

  log.info(
    {
      maxItems,
      popularLimit,
      popularOffset,
      discoverPages,
      languages,
      delayMs,
    },
    "Embedding backfill started"
  );

  // 1) Trending shelves seed broadly popular titles.
  try {
    pool.push(...(await loadTrendingAll()));
    pool.push(...(await loadTrendingIndian()));
    for (const providerId of Object.values(PROVIDERS)) {
      pool.push(...(await loadTrendingPlatform(providerId)));
    }
  } catch (error) {
    log.warn(
      { err: (error as Error).message },
      "Trending seed phase had failures"
    );
  }

  // 2) Regional & OTT catalog discover seed so Hindi/regional series are indexed.
  if (discoverPages > 0) {
    const regional = await loadRegionalDiscoverCatalog(
      languages,
      discoverPages
    );
    pool.push(...regional);
  }

  // 3) Popular historical queries seed intent-rich long tail.
  const popular = await getPopularQueries(popularLimit + popularOffset, 30);
  const selectedQueries = popular.slice(
    popularOffset,
    popularOffset + popularLimit
  );
  for (const { query } of selectedQueries) {
    try {
      const movies = await runAiQuery(query);
      pool.push(...movies);
    } catch (error) {
      log.warn(
        { query, err: (error as Error).message },
        "Popular query run failed"
      );
    }
  }

  const unique = uniqueByMedia(pool).slice(0, maxItems);
  if (unique.length === 0) {
    log.info("No titles collected for embedding backfill");
    return;
  }

  // Batch in slices of 10 (indexMediaEmbeddings caps at 12 per call) with pacing
  // so free-tier embedding RPM limits are respected.
  const BATCH_SIZE = 10;
  for (let i = 0; i < unique.length; i += BATCH_SIZE) {
    await indexMediaEmbeddings(unique.slice(i, i + BATCH_SIZE), "backfill");
    if (delayMs > 0 && i + BATCH_SIZE < unique.length) {
      await sleep(delayMs);
    }
  }

  log.info(
    {
      collected: pool.length,
      unique: unique.length,
      durationMs: Date.now() - startedAt,
    },
    "Embedding backfill completed"
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  backfillEmbeddings()
    .catch((error) => {
      log.error({ err: (error as Error).message }, "Embedding backfill failed");
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeCache();
      await closeDatabase();
    });
}
