import { Request, Response } from "express";
import * as cache from "../cache/index.js";
import { CacheKeys } from "../cache/index.js";
import { TMDB_API_KEY, PROVIDERS } from "../config.js";
import {
  fetchTmdb,
  formatBasicTmdbResult,
  fetchEnrichedDataById,
  fetchRatings,
} from "../services/tmdbService.js";
import {
  getNowPlayingMovieIds,
  markInTheaters,
} from "../services/theatricalService.js";
import { mapSettledLimit } from "../utils/concurrency.js";
import { childLogger } from "../utils/logger.js";
import {
  TrendingResponse,
  EnrichedMedia,
  BasicTmdbResult,
  TmdbRawResult,
  ANIME_KEYWORD_ID,
} from "../types/index.js";

const log = childLogger("trending");

/** Six hours — trending genuinely moves about that fast. */
const TRENDING_TTL_SECONDS = 21_600;

/**
 * Per-item deadline during shelf enrichment. A stalled TMDB retry or OMDb
 * lookup on one title falls back to the basic card instead of holding the
 * whole shelf open past the frontend's timeout.
 */
const ENRICH_ITEM_TIMEOUT_MS = 4_000;

function withItemTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Enrichment timed out after ${ms}ms`)),
      ms
    );
  });
  return Promise.race([promise, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Enriches a shelf with credits, providers and ratings.
 *
 * Bounded and settled. Previously this was `Promise.all` over twelve items,
 * each firing three more requests, across three shelves simultaneously — one
 * unavailable title rejected the batch and blanked the shelf, and the
 * aggregate fan-out was what produced the upstream failures in the first
 * place.
 */
async function enrichShelf(items: BasicTmdbResult[]): Promise<EnrichedMedia[]> {
  const settled = await mapSettledLimit(items, async (item) => {
    return withItemTimeout(
      (async () => {
        const [extra, ratings] = await Promise.all([
          fetchEnrichedDataById(item.id, item.media_type),
          fetchRatings(item.title, item.release_date?.split("-")[0]),
        ]);

        return {
          ...item,
          ...extra,
          imdb_rating: ratings.imdb ?? null,
          rotten_tomatoes: ratings.rt ?? null,
        } as EnrichedMedia;
      })(),
      ENRICH_ITEM_TIMEOUT_MS
    );
  });

  const enriched: EnrichedMedia[] = [];
  let failed = 0;

  for (const [index, result] of settled.entries()) {
    if (result.status === "fulfilled") {
      enriched.push(result.value);
    } else {
      failed++;
      // Keep the un-enriched item rather than dropping it. A poster and title
      // with no rating is still a usable card; a missing card is a hole.
      enriched.push({
        ...items[index],
        imdb_rating: null,
        rotten_tomatoes: null,
      } as EnrichedMedia);
    }
  }

  if (failed > 0) {
    log.warn({ failed, total: items.length }, "Some titles failed enrichment");
  }

  return enriched;
}

/**
 * Serves a trending shelf through the cache, falling back to a stale copy if
 * the upstream refresh fails.
 *
 * Every shelf shared the same read/miss/fetch/write/500 shape, including the
 * bug where an upstream error produced a 500 even though a perfectly
 * serviceable payload was sitting in the cache one second past its TTL.
 */
async function serveShelf(
  res: Response,
  cacheKey: string,
  produce: () => Promise<EnrichedMedia[]>
): Promise<void> {
  try {
    const { value, hit, stale } = await cache.remember(
      cacheKey,
      TRENDING_TTL_SECONDS,
      async () => ({ results: await produce() }) satisfies TrendingResponse
    );

    res.setHeader("X-Cache", stale ? "STALE" : hit ? "HIT" : "MISS");
    res.json(value);
  } catch (error) {
    log.error({ err: (error as Error).message, cacheKey }, "Shelf failed");
    res.status(502).json({ error: "Could not load trending titles" });
  }
}

// ─── Producers ──────────────────────────────────────────────────────────────
// Kept separate from the request handlers so the background refresh job can
// repopulate the cache without faking an Express req/res pair.

export async function loadTrendingAll(): Promise<EnrichedMedia[]> {
  const url = `https://api.themoviedb.org/3/trending/all/week?api_key=${TMDB_API_KEY}&language=en-US`;
  const [data, nowPlaying] = await Promise.all([
    fetchTmdb(url),
    getNowPlayingMovieIds(),
  ]);

  const basicResults = data.results
    .map((item) => formatBasicTmdbResult(item))
    .filter((item): item is BasicTmdbResult => item !== null);

  return markInTheaters(
    await enrichShelf(basicResults.slice(0, 12)),
    nowPlaying
  );
}

export async function loadTrendingIndian(): Promise<EnrichedMedia[]> {
  const movieUrl = `https://api.themoviedb.org/3/discover/movie?api_key=${TMDB_API_KEY}&region=IN&sort_by=popularity.desc&with_original_language=hi|te|ta|ml`;
  const tvUrl = `https://api.themoviedb.org/3/discover/tv?api_key=${TMDB_API_KEY}&watch_region=IN&sort_by=popularity.desc&with_original_language=hi|te|ta|ml`;

  const [movies, tv, nowPlaying] = await Promise.all([
    fetchTmdb(movieUrl),
    fetchTmdb(tvUrl),
    getNowPlayingMovieIds(),
  ]);

  const basicResults = [
    ...movies.results
      .slice(0, 10)
      .map((m) => formatBasicTmdbResult(m, "movie")),
    ...tv.results.slice(0, 10).map((t) => formatBasicTmdbResult(t, "tv")),
  ]
    .filter((item): item is BasicTmdbResult => item !== null)
    .sort(() => Math.random() - 0.5);

  return markInTheaters(
    await enrichShelf(basicResults.slice(0, 12)),
    nowPlaying
  );
}

/**
 * Popular anime: TMDB's "anime" keyword plus the Animation genre, which keeps
 * out live-action adaptations that carry the keyword. Mostly series, with a
 * few films interleaved so they are not buried at the end of the row.
 */
export async function loadTrendingAnime(): Promise<EnrichedMedia[]> {
  const today = new Date().toISOString().slice(0, 10);
  const base = `api_key=${TMDB_API_KEY}&language=en-US&with_genres=16&with_keywords=${ANIME_KEYWORD_ID}&sort_by=popularity.desc`;
  const tvUrl = `https://api.themoviedb.org/3/discover/tv?${base}&vote_count.gte=50&first_air_date.lte=${today}&include_null_first_air_dates=false`;
  const movieUrl = `https://api.themoviedb.org/3/discover/movie?${base}&vote_count.gte=100&primary_release_date.lte=${today}`;

  const [tv, movies] = await Promise.allSettled([
    fetchTmdb(tvUrl),
    fetchTmdb(movieUrl),
  ]);
  if (tv.status === "rejected" && movies.status === "rejected") {
    throw tv.reason;
  }

  const format = (
    settled: PromiseSettledResult<{ results: TmdbRawResult[] }>,
    type: "movie" | "tv"
  ): BasicTmdbResult[] =>
    settled.status === "fulfilled"
      ? (settled.value.results ?? [])
          .map((item) => formatBasicTmdbResult(item, type))
          .filter((item): item is BasicTmdbResult => item !== null)
      : [];

  const series = format(tv, "tv");
  const films = format(movies, "movie");
  const filmTarget = series.length >= 9 ? 3 : 12 - series.length;
  const pickedSeries = series.slice(0, 12 - Math.min(filmTarget, films.length));
  const pickedFilms = films.slice(0, 12 - pickedSeries.length);

  // tv, tv, tv, movie, tv, tv, tv, movie, ...
  const mixed: BasicTmdbResult[] = [];
  while (pickedSeries.length > 0 || pickedFilms.length > 0) {
    mixed.push(...pickedSeries.splice(0, 3));
    if (pickedFilms.length > 0) mixed.push(pickedFilms.shift()!);
  }

  return enrichShelf(mixed.slice(0, 12));
}

export async function loadTrendingPlatform(
  providerId: number
): Promise<EnrichedMedia[]> {
  const url = `https://api.themoviedb.org/3/discover/tv?api_key=${TMDB_API_KEY}&watch_region=IN&with_watch_providers=${providerId}&sort_by=popularity.desc`;
  const data = await fetchTmdb(url);

  const basicResults = data.results
    .map((tv) => formatBasicTmdbResult(tv, "tv"))
    .filter((item): item is BasicTmdbResult => item !== null);

  return enrichShelf(basicResults.slice(0, 12));
}

// ─── Handlers ───────────────────────────────────────────────────────────────

export const getTrendingAll = async (
  _req: Request,
  res: Response
): Promise<void> => {
  await serveShelf(res, CacheKeys.trending("all"), loadTrendingAll);
};

export const getTrendingAnime = async (
  _req: Request,
  res: Response
): Promise<void> => {
  await serveShelf(res, CacheKeys.trending("anime"), loadTrendingAnime);
};

export const getTrendingIndian = async (
  _req: Request,
  res: Response
): Promise<void> => {
  await serveShelf(res, CacheKeys.trending("indian"), loadTrendingIndian);
};

export const getTrendingPlatform = async (
  req: Request,
  res: Response
): Promise<void> => {
  // Express 5 types this as `string | string[]`, since a route can repeat a
  // param name. Ours cannot, but the narrowing has to be explicit.
  const platform = String(req.params.platform ?? "");
  const providerId = PROVIDERS[platform as keyof typeof PROVIDERS];

  if (!providerId) {
    res.status(400).json({
      error: `Unknown platform. Expected one of: ${Object.keys(PROVIDERS).join(", ")}`,
    });
    return;
  }

  await serveShelf(res, CacheKeys.trending(platform), () =>
    loadTrendingPlatform(providerId)
  );
};
