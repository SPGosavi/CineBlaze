import type { BasicTmdbResult, MediaType } from "../types/index.js";
import { extractContentTokens } from "../utils/queryParser.js";
import { TMDB_API_KEY } from "../config.js";
import { getGenreIds } from "../utils/languageMap.js";
import { childLogger } from "../utils/logger.js";
import {
  fetchTmdb,
  fetchTmdbRecommendationsById,
  formatBasicTmdbResult,
  normalizeTitle,
} from "./tmdbService.js";
import type { TmdbRawResult } from "../types/index.js";

const log = childLogger("recommend");

// ─── Recommend mode ─────────────────────────────────────────────────────────

/**
 * Free, deterministic first pass over the discover pool: how much of the
 * request's wording shows up in each title's overview, plus a little rating
 * and genre fit. The LLM then only has to order the best 30.
 */
export function lexicalPreRank(
  query: string,
  pool: BasicTmdbResult[],
  preferredGenres: string[] = []
): BasicTmdbResult[] {
  const queryTokens = extractContentTokens(query, 12);
  const wanted = new Set(preferredGenres.map((g) => g.toLowerCase()));

  return pool
    .map((item, index) => {
      const text = new Set(
        extractContentTokens(`${item.title} ${item.overview ?? ""}`, 200)
      );
      const overlap = queryTokens.filter((t) => text.has(t)).length;
      const genreFit = (item.genres ?? []).filter((g) =>
        wanted.has(g.toLowerCase())
      ).length;
      const score =
        overlap +
        0.1 * (item.vote_average ?? 0) +
        0.3 * genreFit +
        // Keep TMDB's own ordering as the tie-breaker.
        0.001 * (pool.length - index);
      return { item, score };
    })
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);
}

const SEQUEL_SUFFIX =
  /\s+(?:part\s+)?(?:\d+|[ivx]+|two|three|four|returns|reloaded|resurrection|begins|forever|rises|origins?)$/i;

/**
 * A rough franchise identity from the title: the part before a subtitle,
 * minus sequel numbering. "Toy Story 3" and "Toy Story: That Time Forgot"
 * share a key; "Heat" and "Heathers" do not.
 */
export function franchiseKey(item: Pick<BasicTmdbResult, "title">): string {
  const head = item.title.split(/\s*(?::|–|—|\s-\s)\s*/)[0] ?? item.title;
  let key = normalizeTitle(head);
  for (let i = 0; i < 2; i++) key = key.replace(SEQUEL_SUFFIX, "");
  return key.trim();
}

/**
 * Picks `limit` items in order while capping each franchise at
 * `maxPerFranchise` and pushing same-year repeats back a little, so a list
 * is not three entries of one series or one release year.
 */
export function diversify<
  T extends Pick<BasicTmdbResult, "title" | "release_date">,
>(items: T[], limit: number, maxPerFranchise = 2): T[] {
  const perFranchise = new Map<string, number>();
  const years = new Set<string>();
  const picked: T[] = [];
  const deferred: T[] = [];

  for (const item of items) {
    if (picked.length >= limit) break;
    const key = franchiseKey(item);
    const count = perFranchise.get(key) ?? 0;
    if (key && count >= maxPerFranchise) continue;
    const year = (item.release_date ?? "").slice(0, 4);
    if (year && years.has(year) && deferred.length < limit) {
      deferred.push(item);
      continue;
    }
    perFranchise.set(key, count + 1);
    if (year) years.add(year);
    picked.push(item);
  }

  for (const item of deferred) {
    if (picked.length >= limit) break;
    const key = franchiseKey(item);
    const count = perFranchise.get(key) ?? 0;
    if (key && count >= maxPerFranchise) continue;
    perFranchise.set(key, count + 1);
    picked.push(item);
  }
  return picked;
}

// ─── "You might also like" ──────────────────────────────────────────────────

export interface SimilarSource {
  id: number;
  media_type: MediaType;
  genres: string[];
  original_language: string;
}

export interface SimilarInputs {
  recommendations: BasicTmdbResult[];
  similar: BasicTmdbResult[];
  /** Other entries of the source's collection, oldest first. */
  collection: BasicTmdbResult[];
}

/** Genre identity by TMDB id where known, so "Sci-Fi" equals "Science Fiction". */
function genreKey(name: string): string {
  const [id] = getGenreIds([name]);
  return id ? String(id) : name.toLowerCase();
}

function genreJaccard(a: string[], b: string[]): number {
  const left = new Set(a.map(genreKey));
  const right = new Set(b.map(genreKey));
  if (left.size === 0 || right.size === 0) return 0;
  const intersection = [...left].filter((g) => right.has(g)).length;
  return intersection / (left.size + right.size - intersection);
}

/**
 * Scores candidates for a detail page's "You might also like":
 * TMDB recommendations (rank 1.0 → 0.3), TMDB similar (0.6 → 0.2), the same
 * collection (+2), genre Jaccard × 1.5, same language +0.5, and a little
 * vote count and rating. Collection entries come first in release order.
 */
export function scoreSimilarCandidates(
  source: SimilarSource,
  { recommendations, similar, collection }: SimilarInputs,
  limit = 12
): BasicTmdbResult[] {
  const scores = new Map<number, { item: BasicTmdbResult; score: number }>();

  const add = (item: BasicTmdbResult, bonus: number) => {
    if (item.id === source.id) return;
    const entry = scores.get(item.id);
    if (entry) entry.score += bonus;
    else scores.set(item.id, { item, score: bonus });
  };

  const rankWeight = (
    index: number,
    total: number,
    top: number,
    bottom: number
  ) => (total <= 1 ? top : top - ((top - bottom) * index) / (total - 1));

  recommendations.forEach((item, i) =>
    add(item, rankWeight(i, recommendations.length, 1.0, 0.3))
  );
  similar.forEach((item, i) =>
    add(item, rankWeight(i, similar.length, 0.6, 0.2))
  );
  collection.forEach((item) => add(item, 2.0));

  const collectionIds = new Set(collection.map((c) => c.id));
  const ranked = [...scores.values()]
    .filter(
      ({ item }) => collectionIds.has(item.id) || (item.vote_count ?? 0) >= 30
    )
    .map(({ item, score }) => ({
      item,
      score:
        score +
        1.5 * genreJaccard(source.genres, item.genres ?? []) +
        (item.original_language === source.original_language ? 0.5 : 0) +
        0.2 * Math.log10(1 + (item.vote_count ?? 0)) +
        0.1 * (item.vote_average ?? 0),
    }))
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);

  // Collection entries lead, in release order, capped at three.
  const fromCollection = ranked
    .filter((item) => collectionIds.has(item.id))
    .sort((a, b) => (a.release_date ?? "").localeCompare(b.release_date ?? ""))
    .slice(0, 3);
  const rest = ranked.filter((item) => !collectionIds.has(item.id));
  return [
    ...fromCollection,
    ...diversify(rest, limit - fromCollection.length, 3),
  ];
}

/** Other entries of a movie's collection, or [] (TV has no collections). */
async function fetchCollectionParts(
  id: number,
  mediaType: MediaType
): Promise<BasicTmdbResult[]> {
  if (mediaType !== "movie") return [];
  const details = (await fetchTmdb(
    `https://api.themoviedb.org/3/movie/${id}?api_key=${TMDB_API_KEY}&language=en-US`
  )) as unknown as { belongs_to_collection?: { id: number } | null };
  const collectionId = details.belongs_to_collection?.id;
  if (!collectionId) return [];
  const collection = (await fetchTmdb(
    `https://api.themoviedb.org/3/collection/${collectionId}?api_key=${TMDB_API_KEY}&language=en-US`
  )) as unknown as { parts?: TmdbRawResult[] };
  return (collection.parts ?? [])
    .map((part) => formatBasicTmdbResult(part, "movie"))
    .filter(
      (part): part is BasicTmdbResult =>
        part !== null && part.id !== id && Boolean(part.release_date)
    );
}

/**
 * "You might also like" for a title we already have the id of: TMDB
 * recommendations, similar titles and the movie's collection, scored by
 * scoreSimilarCandidates. Every list is best effort.
 */
export async function getNativeSimilarById(
  source: SimilarSource,
  limit = 12
): Promise<BasicTmdbResult[]> {
  const [recommendations, similar, collection] = await Promise.all([
    fetchTmdbRecommendationsById(source.id, source.media_type),
    fetchTmdbRecommendationsById(source.id, source.media_type, "similar"),
    fetchCollectionParts(source.id, source.media_type).catch((error) => {
      log.debug(
        { err: String(error), id: source.id },
        "Collection lookup failed"
      );
      return [] as BasicTmdbResult[];
    }),
  ]);
  return scoreSimilarCandidates(
    source,
    { recommendations, similar, collection },
    limit
  );
}

// ─── For You ────────────────────────────────────────────────────────────────

export const EVENT_WEIGHTS: Record<string, number> = {
  watched: 3,
  watchlisted: 2,
  viewed: 1,
  searched: 0.5,
};

const DECAY_DAYS = 30;

/** Weight of one history event: action weight × exp(−age / 30 days). */
export function eventWeight(
  action: string,
  createdAt: Date | string | null | undefined,
  now: number = Date.now()
): number {
  const base = EVENT_WEIGHTS[action] ?? 0.5;
  const time = createdAt ? new Date(createdAt).getTime() : now;
  const ageDays = Math.max(0, (now - time) / 86_400_000);
  return base * Math.exp(-ageDays / DECAY_DAYS);
}

export interface HistoryEvent {
  tmdbId: number;
  mediaType: string;
  title?: string | null;
  genres: string[] | null;
  action: string;
  createdAt: Date | string | null;
}

/** Genres ordered by decayed, action-weighted history. */
export function weightedTopGenres(
  history: HistoryEvent[],
  limit = 3,
  now: number = Date.now()
): string[] {
  const weights = new Map<string, number>();
  for (const event of history) {
    const weight = eventWeight(event.action, event.createdAt, now);
    for (const genre of event.genres ?? []) {
      if (!genre || genre.startsWith("__")) continue;
      weights.set(genre, (weights.get(genre) ?? 0) + weight);
    }
  }
  return [...weights.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([genre]) => genre);
}

/** Decayed preference for TV over movies, as the dominant type. */
export function weightedPrimaryType(
  history: HistoryEvent[],
  now: number = Date.now()
): MediaType {
  let movie = 0;
  let tv = 0;
  for (const event of history) {
    const weight = eventWeight(event.action, event.createdAt, now);
    if (event.mediaType === "tv") tv += weight;
    else if (event.mediaType === "movie") movie += weight;
  }
  return tv > movie ? "tv" : "movie";
}

/** The most recent distinct watchlisted/watched titles, newest first. */
export function seedTitles(history: HistoryEvent[], limit = 3): HistoryEvent[] {
  const seen = new Set<string>();
  const seeds: HistoryEvent[] = [];
  const sorted = [...history].sort(
    (a, b) =>
      new Date(b.createdAt ?? 0).getTime() -
      new Date(a.createdAt ?? 0).getTime()
  );
  for (const event of sorted) {
    if (event.action !== "watchlisted" && event.action !== "watched") continue;
    if (event.mediaType !== "movie" && event.mediaType !== "tv") continue;
    const key = `${event.mediaType}:${event.tmdbId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    seeds.push(event);
    if (seeds.length >= limit) break;
  }
  return seeds;
}

/** Ids the user already saved or watched — never recommend these back. */
export function seenKeys(history: HistoryEvent[]): Set<string> {
  return new Set(
    history
      .filter((e) => e.action === "watchlisted" || e.action === "watched")
      .map((e) => `${e.mediaType}:${e.tmdbId}`)
  );
}
