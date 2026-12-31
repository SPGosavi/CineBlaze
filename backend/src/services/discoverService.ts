import {
  BROWSE_MAX_OMDB_LOOKUPS_PER_REQUEST,
  TMDB_API_KEY,
} from "../config.js";
import {
  enrichWithDeepData,
  fetchTmdb,
  formatBasicTmdbResult,
} from "./tmdbService.js";
import { childLogger } from "../utils/logger.js";
import type {
  BasicTmdbResult,
  BrowseFilters,
  BrowseResponse,
  Decade,
  EnrichedMedia,
  GenreDef,
} from "../types/index.js";

const log = childLogger("browse");

/** The requested 15–20 results per page. */
export const BROWSE_TARGET = 20;
/** How many TMDB pages one IMDb/RT-filtered request may scan. */
export const MAX_TMDB_PAGES_PER_REQUEST = 3;
/** Upper bound on a post-filtered page so one request never balloons. */
const MAX_RESULTS = 24;

const DECADE_RANGES: Record<Decade, [string | null, string]> = {
  "2020s": ["2020-01-01", "2029-12-31"],
  "2010s": ["2010-01-01", "2019-12-31"],
  "2000s": ["2000-01-01", "2009-12-31"],
  "1990s": ["1990-01-01", "1999-12-31"],
  "1980s": ["1980-01-01", "1989-12-31"],
  "1970s": ["1970-01-01", "1979-12-31"],
  older: [null, "1969-12-31"],
};

/**
 * Builds the TMDB discover URL for a genre page.
 *
 * Pure so every filter mapping can be tested without the network. Returns
 * null when the genre has no TMDB ids for the requested media type (TV has no
 * Horror, Thriller, Romance… genres).
 */
export function buildDiscoverUrl(
  genre: GenreDef,
  f: BrowseFilters,
  tmdbPage: number,
  today: string = new Date().toISOString().slice(0, 10)
): string | null {
  const isTv = f.type === "tv";
  const genreIds = isTv ? genre.tvGenreIds : genre.movieGenreIds;
  if (genreIds.length === 0) return null;

  const dateField = isTv ? "first_air_date" : "primary_release_date";
  const params = new URLSearchParams({
    api_key: TMDB_API_KEY,
    language: "en-US",
    include_adult: "false",
    page: String(tmdbPage),
    // Pipe = OR in TMDB discover; comma would require every id at once.
    with_genres: genreIds.join("|"),
  });

  if (genre.keywordIds?.length) {
    params.set("with_keywords", genre.keywordIds.join("|"));
  }

  // A floor on votes keeps zero-vote placeholders out of the grid.
  let minVotes = 10;
  switch (f.sort) {
    case "top_rated":
      params.set("sort_by", "vote_average.desc");
      minVotes = isTv ? 100 : 300;
      break;
    case "newest":
      params.set("sort_by", `${dateField}.desc`);
      params.set(`${dateField}.lte`, today);
      break;
    case "oldest":
      params.set("sort_by", `${dateField}.asc`);
      break;
    default:
      params.set("sort_by", "popularity.desc");
  }

  if (f.decade) {
    const [gte, lte] = DECADE_RANGES[f.decade];
    if (gte) params.set(`${dateField}.gte`, gte);
    // "newest" already caps at today; keep the tighter of the two bounds.
    const existing = params.get(`${dateField}.lte`);
    params.set(`${dateField}.lte`, existing && existing < lte ? existing : lte);
  }

  if (f.lang) params.set("with_original_language", f.lang);

  if (typeof f.minTmdb === "number" && f.minTmdb > 0) {
    params.set("vote_average.gte", String(f.minTmdb));
    minVotes = Math.max(minVotes, isTv ? 20 : 50);
  }

  params.set("vote_count.gte", String(minVotes));

  return `https://api.themoviedb.org/3/discover/${f.type}?${params.toString()}`;
}

function passesPostFilters(item: EnrichedMedia, f: BrowseFilters): boolean {
  if (typeof f.minImdb === "number" && f.minImdb > 0) {
    const imdb = item.imdb_rating ? parseFloat(item.imdb_rating) : NaN;
    if (!Number.isFinite(imdb) || imdb < f.minImdb) return false;
  }
  if (typeof f.minRt === "number" && f.minRt > 0) {
    const rt = item.rotten_tomatoes ? parseInt(item.rotten_tomatoes, 10) : NaN;
    if (!Number.isFinite(rt) || rt < f.minRt) return false;
  }
  return true;
}

function dedupe(items: EnrichedMedia[]): EnrichedMedia[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.media_type}:${item.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Results for one genre page.
 *
 * TMDB filters everything it can natively (genre, decade, language, TMDB
 * rating). IMDb and Rotten Tomatoes scores only exist in OMDb, so those
 * filters are applied after enrichment by scanning up to three TMDB pages.
 * Providers are skipped: they need a JustWatch call per title and a grid
 * card never shows them.
 */
export async function browseGenre(
  genre: GenreDef,
  f: BrowseFilters
): Promise<BrowseResponse> {
  const base = {
    genre: {
      slug: genre.slug,
      label: genre.label,
      description: genre.description,
    },
    filters: f,
  };

  const firstUrl = buildDiscoverUrl(genre, f, f.page);
  if (!firstUrl) {
    return {
      ...base,
      results: [],
      nextPage: null,
      totalResults: 0,
      notes: [
        `${genre.label} isn't a ${f.type === "tv" ? "series" : "film"} genre on TMDB.`,
      ],
    };
  }

  const postFilter =
    (typeof f.minImdb === "number" && f.minImdb > 0) ||
    (typeof f.minRt === "number" && f.minRt > 0);

  const format = (results: Parameters<typeof formatBasicTmdbResult>[0][]) =>
    results
      .map((item) => formatBasicTmdbResult(item, f.type))
      .filter((item): item is BasicTmdbResult => item !== null);

  if (!postFilter) {
    const data = await fetchTmdb(firstUrl);
    const items = format(data.results ?? []).slice(0, BROWSE_TARGET);
    const results = await enrichWithDeepData(items, BROWSE_TARGET, {
      providers: false,
    });
    const totalPages = Math.min(data.total_pages ?? 1, 50);
    return {
      ...base,
      results: dedupe(results),
      nextPage: f.page < totalPages ? f.page + 1 : null,
      totalResults: data.total_results ?? null,
      notes: [],
    };
  }

  const kept: EnrichedMedia[] = [];
  let scanned = 0;
  let lastFetched = f.page - 1;
  let totalPages = 1;
  let exhausted = false;

  for (let i = 0; i < MAX_TMDB_PAGES_PER_REQUEST; i++) {
    const page = f.page + i;
    const data = await fetchTmdb(buildDiscoverUrl(genre, f, page)!);
    lastFetched = page;
    totalPages = Math.min(data.total_pages ?? 1, 50);

    const remainingBudget = BROWSE_MAX_OMDB_LOOKUPS_PER_REQUEST - scanned;
    const items = format(data.results ?? []).slice(0, remainingBudget);
    if (items.length > 0) {
      const enriched = await enrichWithDeepData(items, items.length, {
        providers: false,
      });
      scanned += items.length;
      kept.push(...enriched.filter((item) => passesPostFilters(item, f)));
    }

    if (page >= totalPages) {
      exhausted = true;
      break;
    }
    if (kept.length >= BROWSE_TARGET) break;
    if (scanned >= BROWSE_MAX_OMDB_LOOKUPS_PER_REQUEST) break;
  }

  log.debug(
    { genre: genre.slug, scanned, kept: kept.length },
    "Post-filtered genre browse"
  );

  const notes = [
    `IMDb and Rotten Tomatoes filters use OMDb ratings; we checked ${scanned} titles for this page.`,
  ];
  if (f.type === "tv" && typeof f.minRt === "number" && f.minRt > 0) {
    notes.push("Rotten Tomatoes rarely rates series, so few will pass.");
  }

  return {
    ...base,
    results: dedupe(kept).slice(0, MAX_RESULTS),
    nextPage: !exhausted && lastFetched < totalPages ? lastFetched + 1 : null,
    totalResults: null,
    notes,
  };
}
