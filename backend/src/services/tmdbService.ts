import * as cache from "../cache/index.js";
import { CacheKeys } from "../cache/index.js";
import {
  TMDB_API_KEY,
  OMDB_API_KEY,
  TMDB_MAX_RETRIES,
  TMDB_TIMEOUT_MS,
} from "../config.js";
import { fetchWithTimeout } from "../utils/http.js";
import { mapSettledLimit } from "../utils/concurrency.js";
import { sleep, backoffDelay, isRetryableStatus } from "../utils/retry.js";
import {
  MediaType,
  BasicTmdbResult,
  WatchProvider,
  Ratings,
  TmdbDetails,
  EnrichedMedia,
  PartialEnrichedMedia,
  PersonRef,
  Suggestion,
  TmdbRawResult,
  TmdbPaginatedResponse,
  TmdbPersonResult,
  TmdbDetailResponse,
  TmdbWatchProvidersResponse,
  OmdbResponse,
  TmdbCollectionResponse,
} from "../types/index.js";
import {
  fetchCombinedJustWatchOffers,
  resolveDirectProviderLink,
} from "./justWatchService.js";
import { childLogger } from "../utils/logger.js";

const log = childLogger("tmdb");

const GENRE_MAP: Record<number, string> = {
  28: "Action",
  12: "Adventure",
  16: "Animation",
  35: "Comedy",
  80: "Crime",
  99: "Documentary",
  18: "Drama",
  10751: "Family",
  14: "Fantasy",
  36: "History",
  27: "Horror",
  10402: "Music",
  9648: "Mystery",
  10749: "Romance",
  878: "Sci-Fi",
  10770: "TV Movie",
  53: "Thriller",
  10752: "War",
  37: "Western",
  10759: "Action & Adventure",
  10762: "Kids",
  10763: "News",
  10764: "Reality",
  10765: "Sci-Fi & Fantasy",
  10766: "Soap",
  10767: "Talk",
  10768: "War & Politics",
};

export async function fetchEnrichedDataById(
  id: number,
  mediaType: MediaType
): Promise<PartialEnrichedMedia | null> {
  if (!id || !mediaType) return null;

  const [details, providers] = await Promise.all([
    fetchTmdbDetails(id, mediaType),
    fetchWatchProviders(id, mediaType),
  ]);

  return {
    id,
    media_type: mediaType,
    genres: details.genres,
    director: details.director,
    directors: details.directors,
    cast: details.cast,
    providers,
    runtime: details.runtime,
    number_of_seasons: details.number_of_seasons,
  };
}

export async function fetchFastDetailsById(
  id: number,
  mediaType: MediaType
): Promise<{
  id: number;
  media_type: MediaType;
  genres: string[];
  director: string;
  cast: string[];
} | null> {
  if (!id || !mediaType) return null;

  const details = await fetchTmdbDetails(id, mediaType);

  return {
    id,
    media_type: mediaType,
    genres: details.genres,
    director: details.director, // may exist
    cast: details.cast, // may exist
  };
}

export async function fetchRatings(
  title: string,
  year: string | undefined,
  imdbId?: string | null
): Promise<Ratings> {
  const cacheKey = CacheKeys.ratings(title, year, imdbId);
  const cached = await cache.get<Ratings>(cacheKey);
  if (cached) return cached;

  try {
    const ratings = await fetchOmdbRatings(title, year, imdbId);
    await cache.set(cacheKey, ratings, 86_400); // 24 hours
    return ratings;
  } catch {
    // Ratings are decoration, not content — a card without an IMDb badge is
    // fine, a failed shelf is not. Deliberately not cached, so a transient
    // OMDb failure does not suppress ratings for the next 24 hours.
    return { imdb: null, rt: null };
  }
}

/**
 * Fetches a TMDB list endpoint, retrying transient failures.
 *
 * Callers treat a throw here as fatal for the whole request, so the trending
 * controllers turned a single dropped connection into a 500 and a blank shelf.
 * Retries cover the connection resets that show up under the fan-out of a cold
 * Discover page, where three shelves enrich twelve items each.
 */
export async function fetchTmdb(url: string): Promise<TmdbPaginatedResponse> {
  let lastError: Error | undefined;

  for (let attempt = 1; attempt <= TMDB_MAX_RETRIES; attempt++) {
    try {
      const res = await fetchWithTimeout(url, TMDB_TIMEOUT_MS);

      if (!res.ok) {
        lastError = new Error(`TMDB Error: ${res.status}`);

        if (isRetryableStatus(res.status) && attempt < TMDB_MAX_RETRIES) {
          const retryAfter = Number(res.headers.get("retry-after"));
          const waitMs =
            Number.isFinite(retryAfter) && retryAfter > 0
              ? retryAfter * 1000
              : backoffDelay(attempt);
          log.warn(
            `[TMDB] ${res.status} on attempt ${attempt}/${TMDB_MAX_RETRIES}, retrying in ${Math.round(waitMs)}ms`
          );
          await sleep(waitMs);
          continue;
        }
        // 4xx other than 429: the request itself is wrong, retrying cannot help.
        throw lastError;
      }

      return (await res.json()) as TmdbPaginatedResponse;
    } catch (e: unknown) {
      lastError = e as Error;

      // A non-retryable HTTP error was rethrown above; do not loop on it.
      if (lastError.message?.startsWith("TMDB Error:")) throw lastError;

      if (attempt < TMDB_MAX_RETRIES) {
        const waitMs = backoffDelay(attempt);
        log.warn(
          `[TMDB] ${lastError.message} on attempt ${attempt}/${TMDB_MAX_RETRIES}, retrying in ${Math.round(waitMs)}ms`
        );
        await sleep(waitMs);
        continue;
      }
    }
  }

  throw lastError ?? new Error("TMDB Error");
}

/**
 * Fallback: Direct Keyword Search
 * Used when AI is rate-limited. Searches Movies and TV.
 */
export function formatBasicTmdbResult(
  item: TmdbRawResult,
  mediaType?: string
): BasicTmdbResult | null {
  if (!item) return null;

  // Map genre_ids to strings immediately
  const genres = item.genre_ids
    ? item.genre_ids.map((id) => GENRE_MAP[id]).filter(Boolean)
    : [];

  return {
    id: item.id,
    title: item.title || item.name || "",
    release_date: item.release_date || item.first_air_date || "",
    overview: item.overview || "",
    poster_path: item.poster_path || "",
    vote_average: item.vote_average || 0,
    media_type: (mediaType ||
      item.media_type ||
      (item.title ? "movie" : "tv")) as MediaType,
    genres: genres,
    original_language: item.original_language || "",
    vote_count: item.vote_count ?? 0,
    backdrop_path: item.backdrop_path ?? null,
  };
}

function toTitleCase(input: string): string {
  return input.replace(/\S+/g, (word) => {
    const first = word.charAt(0).toUpperCase();
    const rest = word.slice(1).toLowerCase();
    return `${first}${rest}`;
  });
}

function extractMediaFromMultiResults(
  results: TmdbRawResult[] | undefined
): TmdbRawResult[] {
  if (!results || results.length === 0) return [];

  const extracted: TmdbRawResult[] = [];
  for (const item of results) {
    if (item.media_type === "movie" || item.media_type === "tv") {
      extracted.push(item);
    } else if (item.media_type === "person" && (item as any).known_for) {
      extracted.push(
        ...((item as any).known_for as any[]).map((m: any) => ({
          ...m,
          media_type: m.title ? "movie" : "tv",
        }))
      );
    }
  }
  return extracted;
}

function buildDirectSearchFallbackQueries(searchQuery: string): string[] {
  const words = searchQuery.split(/\s+/).filter(Boolean);
  const seen = new Set<string>([searchQuery.toLowerCase()]);
  const candidates: string[] = [];

  const addCandidate = (q: string) => {
    const trimmed = q.trim();
    const key = trimmed.toLowerCase();
    if (trimmed.length >= 3 && !seen.has(key)) {
      seen.add(key);
      candidates.push(trimmed);
    }
  };

  if (words.length > 1) {
    // Drop leading words first (e.g. "Taza khabar" -> "khabar")
    for (let drop = 1; drop < words.length; drop++) {
      addCandidate(words.slice(drop).join(" "));
    }
    // Drop trailing words (e.g. "Taza khabar" -> "Taza")
    for (let len = words.length - 1; len >= 1; len--) {
      addCandidate(words.slice(0, len).join(" "));
    }
    // Try longest individual words to survive typos in other words
    const sortedWords = [...words].sort((a, b) => b.length - a.length);
    for (const word of sortedWords) {
      addCandidate(word);
    }
  } else if (words.length === 1 && words[0].length >= 5) {
    // Prefix relaxation for single-word typos (e.g. "Incepton" -> "Incept")
    const prefixLen = Math.max(3, Math.ceil(words[0].length * 0.65));
    addCandidate(words[0].slice(0, prefixLen));
  }

  return candidates.slice(0, 5);
}

/** Lower-case, accent-free, punctuation-free, without a leading "the". */
export function normalizeTitle(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^the /, "");
}

/** Pulls a trailing "2021" or "(2021)" off a query. */
export function splitTrailingYear(query: string): {
  text: string;
  year: string | null;
} {
  const match = /^(.+?)\s*\(?((?:19|20)\d{2})\)?\s*$/.exec(query.trim());
  if (!match) return { text: query.trim(), year: null };
  return { text: match[1].trim(), year: match[2] };
}

/**
 * Scores direct-search candidates so the title the user typed wins over a
 * merely popular partial match, while popularity still breaks ties between
 * similar titles (e.g. remakes).
 */
export function scoreDirectResult(
  query: string,
  item: TmdbRawResult,
  preferredType: MediaType | null = null
): number {
  const q = normalizeTitle(query);
  const title = item.title || item.name || "";
  const original = item.original_title || item.original_name || "";
  const nt = normalizeTitle(title);
  const no = normalizeTitle(original);

  const similarity = Math.max(
    titleSimilarity(query, title),
    titleSimilarity(query, original)
  );
  const exact = q && (nt === q || no === q) ? 1 : 0;
  const prefix = q && (nt.startsWith(q) || no.startsWith(q)) ? 1 : 0;

  return (
    3.0 * similarity +
    1.5 * exact +
    0.8 * prefix +
    0.35 * Math.log10(1 + (item.vote_count ?? 0)) +
    0.25 * Math.log10(1 + (item.popularity ?? 0)) -
    (item.poster_path ? 0 : 1) +
    (preferredType && item.media_type === preferredType ? 0.5 : 0)
  );
}

export interface DirectSearchPerson {
  id: number;
  name: string;
  profile_path: string | null;
  department: string;
  known_for: string[];
  popularity: number;
  similarity: number;
}

export interface DirectSearchResult {
  results: BasicTmdbResult[];
  people: DirectSearchPerson[];
  /** True when some title matched the query exactly or as a prefix. */
  hasTitleMatch: boolean;
}

const DIRECT_RESULT_LIMIT = 20;

/**
 * Title search for the "Find a title" mode and the AI fast paths.
 *
 * - A trailing year ("dune 2021") switches to year-filtered movie/TV search.
 * - Two pages of /search/multi are re-ranked by `scoreDirectResult` rather
 *   than kept in TMDB's order.
 * - Person hits come back separately so the UI can show a people strip.
 * - The spelling-relaxation fallback runs only when nothing matched.
 */
export async function searchTmdbDirectDetailed(
  query: string
): Promise<DirectSearchResult> {
  const normalizedInput = query.trim().replace(/\s+/g, " ");
  log.debug(`[TMDB] Direct Search for: "${normalizedInput}"`);

  // Strip generic suffixes/prefixes that confuse TMDB search, remembering
  // whether the user hinted at a media type.
  const preferredType: MediaType | null = /\b(series|shows?|tv)\b/i.test(
    normalizedInput
  )
    ? "tv"
    : /\b(movies?|films?)\b/i.test(normalizedInput)
      ? "movie"
      : null;
  let searchQuery = normalizedInput
    .replace(/\b(movies?|films?|shows?|series)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!searchQuery) searchQuery = normalizedInput;

  const { text, year } = splitTrailingYear(searchQuery);
  const rankingQuery = year ? text : searchQuery;

  const buildMultiUrl = (q: string, page = 1) =>
    `https://api.themoviedb.org/3/search/multi?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(q)}&language=en-US&include_adult=false&page=${page}`;

  let raw: TmdbRawResult[] = [];

  if (year) {
    const [movies, tv] = await Promise.allSettled([
      fetchTmdb(
        `https://api.themoviedb.org/3/search/movie?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(text)}&primary_release_year=${year}&language=en-US&include_adult=false&page=1`
      ),
      fetchTmdb(
        `https://api.themoviedb.org/3/search/tv?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(text)}&first_air_date_year=${year}&language=en-US&include_adult=false&page=1`
      ),
    ]);
    if (movies.status === "fulfilled") {
      raw.push(
        ...(movies.value.results ?? []).map((m) => ({
          ...m,
          media_type: "movie",
        }))
      );
    }
    if (tv.status === "fulfilled") {
      raw.push(
        ...(tv.value.results ?? []).map((t) => ({ ...t, media_type: "tv" }))
      );
    }
  }

  // Not a year query, or the year filter found nothing: plain multi search.
  if (raw.length === 0) {
    const first = await fetchTmdb(buildMultiUrl(searchQuery));
    raw = [...(first.results ?? [])];
    if ((first.results?.length ?? 0) >= 20 && (first.total_pages ?? 1) > 1) {
      try {
        const second = await fetchTmdb(buildMultiUrl(searchQuery, 2));
        raw.push(...(second.results ?? []));
      } catch {
        // Page two is a bonus; page one is already a usable answer.
      }
    }

    // Case-insensitivity fallback: if the raw query returned nothing and
    // differs from Title Case (e.g. "how i met your mother"), retry.
    if (raw.length === 0) {
      const titleCased = toTitleCase(searchQuery);
      if (titleCased !== searchQuery) {
        log.debug(
          `[TMDB] Retrying direct search with Title Case: "${titleCased}"`
        );
        raw = [...((await fetchTmdb(buildMultiUrl(titleCased))).results ?? [])];
      }
    }
  }

  const people: DirectSearchPerson[] = raw
    .filter((item) => item.media_type === "person")
    .map((item) => {
      const person = item as unknown as TmdbPersonResult;
      return {
        id: person.id,
        name: person.name,
        profile_path: person.profile_path ?? null,
        department: person.known_for_department ?? "",
        known_for: (person.known_for ?? [])
          .map((k) => k.title || k.name || "")
          .filter(Boolean)
          .slice(0, 3),
        popularity: person.popularity ?? 0,
        similarity: titleSimilarity(rankingQuery, person.name),
      };
    })
    .filter((p) => p.similarity >= 0.8)
    .sort((a, b) => b.similarity - a.similarity || b.popularity - a.popularity)
    .slice(0, 3);

  let combined = extractMediaFromMultiResults(raw);

  // Spelling / transliteration relaxation fallback:
  // Query sub-phrases / prefixes and rank candidates against the full query.
  if (combined.length === 0) {
    const fallbackQueries = buildDirectSearchFallbackQueries(rankingQuery);
    const fuzzyCandidates: TmdbRawResult[] = [];

    for (const subQuery of fallbackQueries) {
      log.debug(`[TMDB] Direct search spelling fallback: "${subQuery}"`);
      const subData = await fetchTmdb(buildMultiUrl(subQuery));
      for (const item of extractMediaFromMultiResults(subData.results)) {
        const score = Math.max(
          calculateSimilarity(rankingQuery, item.title || item.name || ""),
          calculateSimilarity(
            rankingQuery,
            item.original_title || item.original_name || ""
          )
        );
        if (score >= 0.55) fuzzyCandidates.push(item);
      }
    }
    combined = fuzzyCandidates;
  }

  // De-duplicate by media type + id.
  const seen = new Set<string>();
  const unique = combined.filter((item) => {
    if (!item.id) return false;
    const key = `${item.media_type}:${item.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const ranked = unique
    .map((item) => ({
      item,
      score: scoreDirectResult(rankingQuery, item, preferredType),
    }))
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);

  const q = normalizeTitle(rankingQuery);
  const hasTitleMatch = ranked.some((item) => {
    const t = normalizeTitle(item.title || item.name || "");
    const o = normalizeTitle(item.original_title || item.original_name || "");
    return Boolean(q) && (t === q || o === q || t.startsWith(q));
  });

  return {
    results: ranked
      .slice(0, DIRECT_RESULT_LIMIT)
      .map((item) => formatTmdbResult(item, item.media_type as MediaType))
      .filter((item): item is BasicTmdbResult => item !== null),
    people,
    hasTitleMatch,
  };
}

export async function searchTmdbDirect(
  query: string
): Promise<BasicTmdbResult[]> {
  try {
    return (await searchTmdbDirectDetailed(query)).results;
  } catch (e) {
    log.error({ err: String(e) }, "Direct Search Failed:");
    throw e;
  }
}

/**
 * Lightweight typeahead: one /search/multi page, no enrichment. Titles are
 * ranked like direct search; up to two matching people are appended.
 */
export async function fetchSuggestions(query: string): Promise<Suggestion[]> {
  const data = await fetchTmdb(
    `https://api.themoviedb.org/3/search/multi?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(query)}&language=en-US&include_adult=false&page=1`
  );
  const results = data.results ?? [];

  const titles: Suggestion[] = results
    .filter((item) => item.media_type === "movie" || item.media_type === "tv")
    .map((item) => ({ item, score: scoreDirectResult(query, item) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map(({ item }) => ({
      kind: "title" as const,
      id: item.id,
      media_type: item.media_type as MediaType,
      title: item.title || item.name || "",
      year: (item.release_date || item.first_air_date || "").slice(0, 4),
      poster_path: item.poster_path || null,
    }));

  const people: Suggestion[] = results
    .filter((item) => item.media_type === "person")
    .map((item) => item as unknown as TmdbPersonResult)
    .filter((p) => titleSimilarity(query, p.name) >= 0.6)
    .slice(0, 2)
    .map((p) => ({
      kind: "person" as const,
      id: p.id,
      name: p.name,
      profile_path: p.profile_path ?? null,
      department: p.known_for_department ?? "",
    }));

  // Six entries total, keeping at least the people that matched.
  return [...titles.slice(0, 6 - people.length), ...people];
}

export interface RecommendPoolOptions {
  mediaType: MediaType;
  languageCode?: string;
  /** Any of these genres (OR). */
  genreIds?: number[];
  excludeGenreIds?: number[];
  dateGte?: string;
  dateLte?: string;
  /** Any of these TMDB keyword ids (OR). */
  keywordIds?: number[];
  maxRuntime?: number | null;
  providerIds?: number[];
  watchRegion?: string;
  /** Popularity pages to fetch (the top-rated list is always one page). */
  pages?: number;
}

/** Builds a `/discover` URL for the recommendation pool. Exported for tests. */
export function buildRecommendPoolUrl(
  options: RecommendPoolOptions,
  sort: "popularity.desc" | "vote_average.desc",
  page: number
): string {
  const {
    mediaType,
    languageCode,
    genreIds = [],
    excludeGenreIds = [],
    dateGte,
    dateLte,
    keywordIds = [],
    maxRuntime,
    providerIds = [],
    watchRegion = "IN",
  } = options;

  const params = new URLSearchParams({
    api_key: TMDB_API_KEY,
    sort_by: sort,
    include_adult: "false",
    page: String(page),
    // Top-rated lists need a higher floor so a 10/10 from five votes cannot
    // lead the pool; popularity lists only need to skip near-empty entries.
    "vote_count.gte": String(
      sort === "vote_average.desc" ? (mediaType === "tv" ? 80 : 200) : 30
    ),
  });
  // Pipe = OR in TMDB's discover API; comma = AND (requires every listed
  // genre on the same title at once). Callers pass several mood-expanded
  // genres meaning "any of these" — an AND here was often an empty
  // intersection and made some mood chips return nothing.
  if (genreIds.length > 0) params.set("with_genres", genreIds.join("|"));
  if (excludeGenreIds.length > 0) {
    params.set("without_genres", excludeGenreIds.join(","));
  }
  if (languageCode) params.set("with_original_language", languageCode);
  const dateField =
    mediaType === "tv" ? "first_air_date" : "primary_release_date";
  if (dateGte) params.set(`${dateField}.gte`, dateGte);
  if (dateLte) params.set(`${dateField}.lte`, dateLte);
  if (keywordIds.length > 0) params.set("with_keywords", keywordIds.join("|"));
  if (maxRuntime) params.set("with_runtime.lte", String(maxRuntime));
  if (providerIds.length > 0) {
    params.set("with_watch_providers", providerIds.join("|"));
    params.set("watch_region", watchRegion);
  }

  return `https://api.themoviedb.org/3/discover/${mediaType}?${params.toString()}`;
}

/**
 * Candidate pool for recommendations: popular titles (`pages` pages) and the
 * best-rated page, interleaved and de-duplicated, so the pool is neither only
 * blockbusters nor only obscure acclaimed titles.
 */
export async function fetchRecommendPool(
  options: RecommendPoolOptions
): Promise<BasicTmdbResult[]> {
  const pages = Math.max(1, Math.min(options.pages ?? 2, 3));
  const urls = [
    ...Array.from({ length: pages }, (_, i) =>
      buildRecommendPoolUrl(options, "popularity.desc", i + 1)
    ),
    buildRecommendPoolUrl(options, "vote_average.desc", 1),
  ];
  log.debug({ urls: urls.length }, "[TMDB] Fetching recommend pool");

  // `fetchTmdb` retries transient failures; one failed list just shrinks
  // the pool instead of failing the request.
  const settled = await Promise.allSettled(urls.map((url) => fetchTmdb(url)));
  const lists = settled.map((result) =>
    result.status === "fulfilled"
      ? (result.value.results ?? [])
          .map((item) => formatTmdbResult(item, options.mediaType))
          .filter((item): item is BasicTmdbResult => item !== null)
      : []
  );
  if (settled.every((result) => result.status === "rejected")) {
    log.error("[TMDB] Recommend pool fetch failed for every list");
  }

  const popular = lists.slice(0, pages).flat();
  const topRated = lists[pages] ?? [];
  const interleaved: BasicTmdbResult[] = [];
  const longest = Math.max(popular.length, topRated.length);
  for (let i = 0; i < longest; i++) {
    // Two popular titles per top-rated one keeps the pool approachable.
    if (popular[2 * i]) interleaved.push(popular[2 * i]);
    if (popular[2 * i + 1]) interleaved.push(popular[2 * i + 1]);
    if (topRated[i]) interleaved.push(topRated[i]);
  }

  const seen = new Set<number>();
  return interleaved.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

/** Resolves free-text plot words to TMDB keyword ids (best effort). */
export async function resolveKeywordIds(
  terms: string[],
  perTerm = 2
): Promise<number[]> {
  const lists = await Promise.allSettled(
    terms.map(async (term) => {
      const data = (await fetchTmdb(
        `https://api.themoviedb.org/3/search/keyword?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(term)}&page=1`
      )) as unknown as { results?: { id: number }[] };
      return (data.results ?? []).slice(0, perTerm).map((k) => k.id);
    })
  );
  return [
    ...new Set(
      lists.flatMap((result) =>
        result.status === "fulfilled" ? result.value : []
      )
    ),
  ];
}
export async function getNativeTmdbRecommendations(
  title: string,
  year: string | undefined,
  mediaType: MediaType
): Promise<BasicTmdbResult[]> {
  if (!title || !mediaType) return [];
  const cleanTitle = String(title)
    .replace(/\(\d{4}\)/g, "")
    .trim();

  // First try deterministic sequel/franchise expansion for movies.
  if (mediaType === "movie") {
    const fromCollection = await fetchCollectionRecommendations(
      cleanTitle,
      year
    );
    if (fromCollection.length > 0) return fromCollection;
  }

  let searchResult = await performTmdbSearch(cleanTitle, year, mediaType);
  if (!searchResult)
    searchResult = await performTmdbSearch(cleanTitle, null, mediaType);

  if (!searchResult) return [];

  const url = `https://api.themoviedb.org/3/${mediaType}/${searchResult.id}/similar?api_key=${TMDB_API_KEY}&language=en-US&page=1`;

  try {
    const data = await fetchTmdb(url);
    if (!data.results || data.results.length === 0) return [];
    return data.results
      .slice(0, 10)
      .map((item) => formatTmdbResult(item, mediaType))
      .filter((item): item is BasicTmdbResult => item !== null);
  } catch (e) {
    return [];
  }
}

export async function fetchTmdbRecommendationsById(
  id: number,
  mediaType: MediaType,
  source: "recommendations" | "similar" = "recommendations"
): Promise<BasicTmdbResult[]> {
  try {
    const data = await fetchTmdb(
      `https://api.themoviedb.org/3/${mediaType}/${id}/${source}?api_key=${TMDB_API_KEY}&language=en-US&page=1`
    );
    return (data.results ?? [])
      .map((item) => formatTmdbResult(item, mediaType))
      .filter((item): item is BasicTmdbResult => item !== null);
  } catch (e) {
    log.debug({ err: String(e), id, mediaType }, `[TMDB] ${source} failed`);
    return [];
  }
}

export async function enrichWithDeepData(
  items: BasicTmdbResult[],
  limit: number = 20,
  { providers: withProviders = true }: { providers?: boolean } = {}
): Promise<EnrichedMedia[]> {
  if (!items || !Array.isArray(items)) return [];

  // Ensure we don't exceed array bounds
  const safeLimit = Math.min(items.length, limit);

  const topItems = items.slice(0, safeLimit);
  const remaining = items.slice(safeLimit);

  // Bounded and settled. This was `Promise.all` over up to twenty items, each
  // firing three more requests — sixty concurrent sockets, where a single
  // failure rejected the lot and returned nothing.
  const settled = await mapSettledLimit(topItems, async (item) => {
    const year = item.release_date?.split("-")[0];
    const type = item.media_type;

    const [ratings, details, providers] = await Promise.all([
      // fetchRatings rather than fetchOmdbRatings: same data, but cached for
      // 24h and it swallows OMDb failures instead of rejecting the item.
      fetchRatings(item.title, year),
      fetchTmdbDetails(item.id, type),
      withProviders
        ? fetchWatchProviders(
            item.id,
            type,
            Array.from(
              new Set(
                [
                  item.title,
                  (item as any).original_title || (item as any).original_name,
                ].filter(Boolean)
              )
            )
          )
        : Promise.resolve([] as WatchProvider[]),
    ]);

    return {
      ...item,
      media_type: type,
      imdb_rating: ratings.imdb,
      // Was `(ratings as any).rotten`, a field this shape has never had, so
      // every search result and every "find similar" card silently rendered
      // without its Rotten Tomatoes score. The `as any` is what hid it.
      rotten_tomatoes: ratings.rt,
      imdb_id: (item as any).imdb_id || ratings.imdbId || null,
      director: details.director,
      directors: details.directors,
      cast: details.cast,
      genres: details.genres.length > 0 ? details.genres : (item.genres ?? []),
      providers,
      runtime: details.runtime ?? ratings.runtime ?? null,
      number_of_seasons:
        details.number_of_seasons ?? ratings.totalSeasons ?? null,
    } satisfies EnrichedMedia;
  });

  const enriched = settled.map((result, index) =>
    result.status === "fulfilled"
      ? result.value
      : // Degrade to the unenriched item instead of dropping it.
        ({
          ...topItems[index],
          imdb_rating: null,
          rotten_tomatoes: null,
        } satisfies EnrichedMedia)
  );

  return [...enriched, ...remaining] as EnrichedMedia[];
}

/**
 * Resolves an IMDb / Cinemeta ID (tt...) directly via Stremio's official Cinemeta catalog.
 * Acts as a resilient fallback for titles or series where TMDB/OMDb do not provide an IMDb ID.
 */
export async function fetchCinemetaId(
  title: string,
  mediaType: MediaType,
  year?: string
): Promise<string | null> {
  if (!title) return null;
  const stremioType = mediaType === "movie" ? "movie" : "series";
  const url = `https://v3-cinemeta.strem.io/catalog/${stremioType}/top/search=${encodeURIComponent(
    title
  )}.json`;

  try {
    const res = await fetchWithTimeout(url, 4000);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      metas?: Array<{ id: string; name: string; year?: string | number }>;
    };
    if (!data?.metas || data.metas.length === 0) return null;

    const cleanTitle = title.trim().toLowerCase();
    const cleanYear = year ? String(year).trim() : null;

    if (cleanYear) {
      const exact = data.metas.find(
        (m) =>
          m.id?.startsWith("tt") &&
          m.name?.trim().toLowerCase() === cleanTitle &&
          String(m.year).includes(cleanYear)
      );
      if (exact) return exact.id;
    }

    const exactTitle = data.metas.find(
      (m) =>
        m.id?.startsWith("tt") && m.name?.trim().toLowerCase() === cleanTitle
    );
    if (exactTitle) return exactTitle.id;

    const firstValid = data.metas.find((m) => m.id?.startsWith("tt"));
    return firstValid?.id ?? null;
  } catch {
    return null;
  }
}

export async function fetchEnrichedData(
  title: string,
  year: string | undefined,
  preferredType: MediaType,
  expectedLanguages?: string[],
  strictMediaType = false
): Promise<EnrichedMedia | null> {
  if (!title) return null;
  const searchResult = await fetchTmdbRobust(
    title,
    year,
    preferredType,
    expectedLanguages,
    strictMediaType
  );
  if (!searchResult) return null;

  const [details, omdbData, providers] = await Promise.all([
    fetchTmdbDetails(searchResult.id, searchResult.media_type as MediaType),
    fetchOmdbRatings(
      searchResult.title,
      searchResult.release_date?.split("-")[0] || year
    ),
    fetchWatchProviders(
      searchResult.id,
      searchResult.media_type as MediaType,
      Array.from(
        new Set(
          [
            searchResult.title,
            (searchResult as any).original_title ||
              (searchResult as any).original_name,
          ].filter(Boolean)
        )
      )
    ),
  ]);

  let imdbId = omdbData.imdbId || null;
  if (!imdbId) {
    imdbId = await fetchCinemetaId(
      searchResult.title,
      searchResult.media_type as MediaType,
      searchResult.release_date?.split("-")[0] || year
    );
  }

  return {
    ...searchResult,
    genres: details.genres,
    director: details.director,
    directors: details.directors,
    cast: details.cast,
    imdb_rating: omdbData.imdb,
    rotten_tomatoes: omdbData.rt,
    imdb_id: imdbId,
    providers: providers,
    runtime: details.runtime ?? omdbData.runtime ?? null,
    number_of_seasons:
      details.number_of_seasons ?? omdbData.totalSeasons ?? null,
  } as EnrichedMedia;
}

async function fetchCollectionRecommendations(
  title: string,
  year?: string
): Promise<BasicTmdbResult[]> {
  const seed =
    (await performTmdbSearch(title, year, "movie")) ||
    (await performTmdbSearch(title, null, "movie"));
  if (!seed) return [];

  try {
    const detailUrl = `https://api.themoviedb.org/3/movie/${seed.id}?api_key=${TMDB_API_KEY}`;
    const detailRes = await fetchWithTimeout(detailUrl, TMDB_TIMEOUT_MS);
    if (!detailRes.ok) return [];

    const detail = (await detailRes.json()) as TmdbDetailResponse;
    const collectionId = detail.belongs_to_collection?.id;
    if (!collectionId) return [];

    const collectionUrl = `https://api.themoviedb.org/3/collection/${collectionId}?api_key=${TMDB_API_KEY}&language=en-US`;
    const collectionRes = await fetchWithTimeout(
      collectionUrl,
      TMDB_TIMEOUT_MS
    );
    if (!collectionRes.ok) return [];

    const collection = (await collectionRes.json()) as TmdbCollectionResponse;
    const parts = Array.isArray(collection.parts) ? collection.parts : [];

    return parts
      .filter((part) => part.id !== seed.id)
      .sort((a, b) => {
        const ay = Number((a.release_date || "0").slice(0, 4)) || 0;
        const by = Number((b.release_date || "0").slice(0, 4)) || 0;
        return ay - by;
      })
      .slice(0, 10)
      .map((part) => formatTmdbResult(part, "movie"))
      .filter((item): item is BasicTmdbResult => item !== null);
  } catch {
    return [];
  }
}

async function fetchTmdbRobust(
  title: string,
  year: string | undefined,
  preferredType: MediaType,
  expectedLanguages?: string[],
  strictMediaType = false
): Promise<BasicTmdbResult | null> {
  if (!title) return null;

  // Aggressive cleaning: remove (YYYY), YYYY at end, "The movie X", "X movie"
  let cleanTitle = String(title)
    .replace(/\(\d{4}\)/g, "") // remove (2009)
    .replace(/\s\d{4}$/, "") // remove 2009 at end
    .replace(/^(the movie|the show|movie|show)\s+/i, "") // remove prefixes
    .replace(/\s+(movie|show)$/i, "") // remove suffixes
    .trim();

  let result = await performTmdbSearch(
    cleanTitle,
    year,
    preferredType,
    expectedLanguages
  );
  if (result || strictMediaType) return result;
  const fallbackType: MediaType = preferredType === "movie" ? "tv" : "movie";
  return await performTmdbSearch(
    cleanTitle,
    year,
    fallbackType,
    expectedLanguages
  );
}

/** Lower-cases and strips accents, so "Am�lie" compares equal to "amelie". */
function foldAccents(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/** Levenshtein-distance based similarity, normalized to [0, 1] (1 = identical). Case/punctuation/accent-insensitive. */
export function titleSimilarity(str1: string, str2: string): number {
  if (!str1 || !str2) return 0;
  const s1 = foldAccents(str1).replace(/[^\p{L}\p{N}]/gu, "");
  const s2 = foldAccents(str2).replace(/[^\p{L}\p{N}]/gu, "");
  if (s1 === s2) return 1.0;
  if (s1.length === 0 || s2.length === 0) return 0.0;

  const matrix = Array(s2.length + 1)
    .fill(null)
    .map(() => Array(s1.length + 1).fill(null));

  for (let i = 0; i <= s1.length; i++) matrix[0][i] = i;
  for (let j = 0; j <= s2.length; j++) matrix[j][0] = j;

  for (let j = 1; j <= s2.length; j++) {
    for (let i = 1; i <= s1.length; i++) {
      const indicator = s1[i - 1] === s2[j - 1] ? 0 : 1;
      matrix[j][i] = Math.min(
        matrix[j][i - 1] + 1, // insertion
        matrix[j - 1][i] + 1, // deletion
        matrix[j - 1][i - 1] + indicator // substitution
      );
    }
  }
  const distance = matrix[s2.length][s1.length];
  const maxLength = Math.max(s1.length, s2.length);
  return (maxLength - distance) / maxLength;
}

const calculateSimilarity = titleSimilarity;

interface ScoredTmdbResult extends TmdbRawResult {
  _similarityScore: number;
}

/**
 * Checks whether a TMDB candidate's title is a plausible match for `queryTitle`,
 * preventing loose year-only or top-popularity fallbacks from turning a bad
 * guess like "Future" (2022) into an unrelated title like "The Future Of".
 */
export function isReasonableTitleMatch(
  queryTitle: string,
  item: TmdbRawResult
): boolean {
  const normalizedQuery = queryTitle.toLowerCase().trim();
  if (!normalizedQuery) return false;

  const candidates = [
    item.title || item.name || "",
    item.original_title || item.original_name || "",
  ]
    .map((s) => s.toLowerCase().trim())
    .filter(Boolean);

  for (const candidate of candidates) {
    if (candidate === normalizedQuery) return true;
    if (calculateSimilarity(normalizedQuery, candidate) >= 0.62) return true;

    // Allow subtitle extensions like "Pushpa" -> "Pushpa: The Rise" or "Pushpa 2 - The Rule"
    if (
      normalizedQuery.length >= 4 &&
      (candidate.startsWith(`${normalizedQuery}:`) ||
        candidate.startsWith(`${normalizedQuery} -`) ||
        candidate.startsWith(`${normalizedQuery} –`) ||
        candidate.startsWith(`${normalizedQuery} —`))
    ) {
      return true;
    }
  }

  return false;
}

function filterByExpectedLanguages(
  results: TmdbRawResult[],
  expectedLanguages?: string[]
): TmdbRawResult[] {
  if (!expectedLanguages || expectedLanguages.length === 0) return results;
  const expected = new Set(expectedLanguages.map((l) => l.toLowerCase()));
  return results.filter(
    (item) =>
      !item.original_language ||
      expected.has(item.original_language.toLowerCase())
  );
}

/**
 * Searches TMDB for a single best-matching title, with a multi-stage fallback
 * chain to handle misspellings/transliteration variance in AI-suggested or
 * user-typed titles:
 *   1. Exact search on `queryTitle` as given.
 *   2. If empty and multi-word: retry with a shorter, relaxed query (drop trailing words).
 *   3. If still empty: progressively drop *leading* words (e.g. "Ti Sadhya Kay Karte" →
 *      "Sadhya Kay Karte" → "Kay Karte") and score every candidate from each sub-query
 *      against the *original* full title via `calculateSimilarity`. Stop at the first
 *      sub-query whose best candidate scores >= 0.70.
 *
 * Once a result set exists, candidates are filtered to `expectedLanguages` (when
 * provided) and ranked by: exact title + year match, exact title match (any year),
 * year + title-similarity match, then title-similarity fallback.
 */
async function performTmdbSearch(
  queryTitle: string,
  year: string | null | undefined,
  mediaType: MediaType,
  expectedLanguages?: string[]
): Promise<BasicTmdbResult | null> {
  const endpoint = mediaType === "tv" ? "tv" : "movie";
  const baseUrl = `https://api.themoviedb.org/3/search/${endpoint}?api_key=${TMDB_API_KEY}&language=en-US&page=1`;

  try {
    let data = await fetchTmdb(
      `${baseUrl}&query=${encodeURIComponent(queryTitle)}`
    );

    // Relaxed search if no results and query has multiple words
    if (
      (!data.results || data.results.length === 0) &&
      queryTitle.includes(" ")
    ) {
      const words = queryTitle.split(" ");
      if (words.length > 1) {
        const relaxedQuery = words
          .slice(0, Math.min(words.length - 1, 3))
          .join(" ");
        log.debug(
          `[TMDB] No results for "${queryTitle}". Trying relaxed: "${relaxedQuery}"`
        );
        const relaxedData = await fetchTmdb(
          `${baseUrl}&query=${encodeURIComponent(relaxedQuery)}`
        );
        if (relaxedData) {
          if (relaxedData.results && relaxedData.results.length > 0) {
            data = relaxedData;
          }
        }

        // Transliteration / Spelling robust fallback
        // Try progressively shorter sub-queries by dropping words from the start
        // e.g. "Ti Sadhya Kay Karte" → "Sadhya Kay Karte" → "Kay Karte"
        // This ensures we eventually skip past the misspelled word(s).
        if (!data.results || data.results.length === 0) {
          let bestCandidates: ScoredTmdbResult[] | null = null;

          for (let drop = 1; drop < words.length; drop++) {
            const subQuery = words.slice(drop).join(" ");
            if (subQuery.length < 3) break; // Too short to be useful

            log.debug(`[TMDB] Spelling fallback (drop ${drop}): "${subQuery}"`);
            const subData = await fetchTmdb(
              `${baseUrl}&query=${encodeURIComponent(subQuery)}`
            );
            if (subData) {
              if (subData.results && subData.results.length > 0) {
                // Score every candidate against the original full query title
                const candidates: ScoredTmdbResult[] = subData.results.map(
                  (item) => {
                    const t = item.title || item.name || "";
                    const ot = item.original_title || item.original_name || "";
                    const score1 = calculateSimilarity(queryTitle, t);
                    const score2 = calculateSimilarity(queryTitle, ot);
                    return {
                      ...item,
                      _similarityScore: Math.max(score1, score2),
                    };
                  }
                );

                candidates.sort(
                  (a, b) => b._similarityScore - a._similarityScore
                );

                if (candidates[0]._similarityScore >= 0.7) {
                  log.debug(
                    `[TMDB] Found fuzzy match: "${candidates[0].title || candidates[0].name}" (Score: ${candidates[0]._similarityScore.toFixed(2)})`
                  );
                  bestCandidates = candidates;
                  break; // Use the first sub-query that yields a strong match
                } else {
                  log.debug(
                    `[TMDB] Best candidate from "${subQuery}": "${candidates[0].title || candidates[0].name}" (Score: ${candidates[0]._similarityScore.toFixed(2)}) — below threshold`
                  );
                }
              }
            }
          }

          if (bestCandidates) {
            data.results = bestCandidates;
          }
        }
      }
    }

    if (!data.results || data.results.length === 0) {
      log.debug(`[TMDB] No results for "${queryTitle}"`);
      return null;
    }

    const candidates = filterByExpectedLanguages(
      data.results,
      expectedLanguages
    );
    if (candidates.length === 0) {
      log.debug(
        `[TMDB] Results for "${queryTitle}" rejected by language filter (${expectedLanguages?.join(",")})`
      );
      return null;
    }

    const normalizedQuery = queryTitle.toLowerCase().trim();
    const yearStr = year ? String(year) : null;

    const exactTitle = (item: TmdbRawResult) => {
      const t = (item.title || item.name || "").toLowerCase().trim();
      const ot = (item.original_title || item.original_name || "")
        .toLowerCase()
        .trim();
      const match = t === normalizedQuery || ot === normalizedQuery;
      if (match)
        log.debug(`[TMDB] Title Match: "${t}" === "${normalizedQuery}"`);
      return match;
    };
    const matchesYear = (item: TmdbRawResult) => {
      const d = item.release_date || item.first_air_date;
      const match = !!(d && yearStr && d.startsWith(yearStr));
      if (match)
        log.debug(`[TMDB] Year Match: "${d}" starts with "${yearStr}"`);
      return match;
    };

    // 1. Exact title + year match (strongest signal)
    if (yearStr) {
      const best = candidates.find(
        (item) => exactTitle(item) && matchesYear(item)
      );
      if (best) return formatTmdbResult(best, mediaType);
    }

    // 2. Exact title match (any year)
    const exactOnly = candidates.find(exactTitle);
    if (exactOnly) return formatTmdbResult(exactOnly, mediaType);

    // 3. Year match among title-similar results
    if (yearStr) {
      const yearMatch = candidates.find(
        (item) => matchesYear(item) && isReasonableTitleMatch(queryTitle, item)
      );
      if (yearMatch) return formatTmdbResult(yearMatch, mediaType);
    }

    // 4. Fallback: highest-popularity candidate that reasonably matches the title
    const reasonable = candidates.find((item) =>
      isReasonableTitleMatch(queryTitle, item)
    );
    if (reasonable) {
      log.debug(
        `[TMDB] No exact match for "${queryTitle}" (${yearStr}). Using similar result: "${reasonable.title || reasonable.name}"`
      );
      return formatTmdbResult(reasonable, mediaType);
    }

    log.debug(
      `[TMDB] No language/title-compatible match for "${queryTitle}" (${yearStr})`
    );
    return null;
  } catch (e) {
    return null;
  }
}

/**
 * Pulls genres, director and cast out of a TMDB detail payload.
 *
 * Split out of `fetchTmdbDetails` so `fetchFullDetailsById` can reuse the
 * credit-parsing rules — in particular the TV fallback chain of
 * `created_by` -> executive producer -> "Unknown" — without duplicating them.
 *
 * `castLimit` exists because the two callers want different amounts: a card
 * shows three names, a detail page has room for the top billing.
 */
function parseTmdbDetails(
  data: TmdbDetailResponse,
  mediaType: MediaType,
  castLimit = 3
): TmdbDetails {
  const genres = data.genres ? data.genres.map((g) => g.name).slice(0, 3) : [];

  const directors: PersonRef[] = [];
  const seenDirectors = new Set<number>();
  const addDirector = (p: { id?: number; name: string }) => {
    if (typeof p.id !== "number" || seenDirectors.has(p.id)) return;
    seenDirectors.add(p.id);
    directors.push({ id: p.id, name: p.name });
  };

  let director = "Unknown";
  if (mediaType === "movie") {
    // Every credited director, so co-directed films link to both people.
    const crew = (data.credits?.crew ?? []).filter((p) => p.job === "Director");
    crew.forEach(addDirector);
    const names = Array.from(new Set(crew.map((p) => p.name)));
    if (names.length > 0) director = names.join(", ");
  } else if (data.created_by && data.created_by.length > 0) {
    data.created_by.forEach(addDirector);
    director = data.created_by.map((c) => c.name).join(", ");
  } else {
    const exec = data.credits?.crew?.find(
      (p) => p.job === "Executive Producer"
    );
    if (exec) {
      director = exec.name;
      addDirector(exec);
    }
  }

  const cast = data.credits?.cast?.slice(0, castLimit).map((c) => c.name) ?? [];

  const runtime =
    mediaType === "movie" &&
    typeof data.runtime === "number" &&
    data.runtime > 0
      ? data.runtime
      : null;

  let number_of_seasons: number | null = null;
  if (mediaType === "tv") {
    if (
      typeof data.number_of_seasons === "number" &&
      data.number_of_seasons > 0
    ) {
      number_of_seasons = data.number_of_seasons;
    } else if (
      Array.isArray((data as any).seasons) &&
      (data as any).seasons.length > 0
    ) {
      const positiveSeasons = (data as any).seasons.filter(
        (s: any) => s.season_number > 0
      );
      number_of_seasons =
        positiveSeasons.length > 0
          ? positiveSeasons.length
          : (data as any).seasons.length;
    }
  }

  return { genres, director, directors, cast, runtime, number_of_seasons };
}

/**
 * Picks the best YouTube trailer key from a TMDB videos response.
 * Returns null when no suitable video exists.
 */
function pickTrailerKey(videos: TmdbDetailResponse["videos"]): string | null {
  const results = videos?.results;
  if (!results || results.length === 0) return null;

  const ytVideos = results.filter((v) => v.site === "YouTube");
  if (ytVideos.length === 0) return null;

  // 1. Official Trailer
  const officialTrailer = ytVideos.find(
    (v) => v.type === "Trailer" && v.official
  );
  if (officialTrailer) return officialTrailer.key;

  // 2. Any Trailer
  const anyTrailer = ytVideos.find((v) => v.type === "Trailer");
  if (anyTrailer) return anyTrailer.key;

  // 3. Official Teaser
  const officialTeaser = ytVideos.find(
    (v) => v.type === "Teaser" && v.official
  );
  if (officialTeaser) return officialTeaser.key;

  // 4. Fallback: first YouTube video
  return ytVideos[0].key;
}

async function fetchTmdbDetails(
  id: number,
  mediaType: MediaType
): Promise<TmdbDetails> {
  const url = `https://api.themoviedb.org/3/${mediaType}/${id}?api_key=${TMDB_API_KEY}&append_to_response=credits`;
  for (let attempt = 1; attempt <= TMDB_MAX_RETRIES; attempt++) {
    try {
      const res = await fetchWithTimeout(url, TMDB_TIMEOUT_MS);
      if (!res.ok) {
        if (isRetryableStatus(res.status) && attempt < TMDB_MAX_RETRIES) {
          await sleep(backoffDelay(attempt));
          continue;
        }
        break;
      }
      const data = (await res.json()) as TmdbDetailResponse;
      return parseTmdbDetails(data, mediaType);
    } catch {
      if (attempt < TMDB_MAX_RETRIES) {
        await sleep(backoffDelay(attempt));
        continue;
      }
      break;
    }
  }
  return {
    genres: [],
    director: "Unknown",
    directors: [],
    cast: [],
    runtime: null,
    number_of_seasons: null,
  };
}

/**
 * Fetches everything needed to render a title from its TMDB id alone.
 *
 * `fetchEnrichedDataById` deliberately returns only genres/director/cast: it
 * was written for the Phase 2 details modal, which opened with the title,
 * poster and overview already in hand from the card the user clicked and only
 * needed the missing extras backfilled.
 *
 * The Next.js detail route has no such prior state — an id from the URL is
 * all it gets — so it needs the full record. The underlying TMDB request
 * already returns title, poster, overview and release date; the old path
 * simply discarded them.
 *
 * Returns null when TMDB has no such id, which the controller turns into a
 * 404 rather than an empty page.
 */
export async function fetchFullDetailsById(
  id: number,
  mediaType: MediaType
): Promise<EnrichedMedia | null> {
  if (!id || !mediaType) return null;

  const url = `https://api.themoviedb.org/3/${mediaType}/${id}?api_key=${TMDB_API_KEY}&append_to_response=credits,videos,external_ids`;
  let data: TmdbDetailResponse | undefined;
  for (let attempt = 1; attempt <= TMDB_MAX_RETRIES; attempt++) {
    try {
      const res = await fetchWithTimeout(url, TMDB_TIMEOUT_MS);
      if (!res.ok) {
        if (isRetryableStatus(res.status) && attempt < TMDB_MAX_RETRIES) {
          await sleep(backoffDelay(attempt));
          continue;
        }
        return null;
      }
      data = (await res.json()) as TmdbDetailResponse;
      break;
    } catch (e) {
      if (attempt < TMDB_MAX_RETRIES) {
        await sleep(backoffDelay(attempt));
        continue;
      }
      log.warn(
        { err: String(e), mediaType, id },
        "[TMDB] Full detail fetch failed"
      );
      return null;
    }
  }

  if (!data) return null;

  const title = data.title || data.name || "";
  if (!title) return null;

  const releaseDate = data.release_date || data.first_air_date || "";
  const details = parseTmdbDetails(data, mediaType, 10);
  let imdbId =
    (data as any).imdb_id || (data as any).external_ids?.imdb_id || null;

  // Both are independently cached and neither blocks the other.
  const [providers, ratings] = await Promise.all([
    fetchWatchProviders(
      id,
      mediaType,
      Array.from(
        new Set(
          [
            title,
            (data as any).original_title || (data as any).original_name,
          ].filter(Boolean)
        )
      )
    ),
    fetchRatings(title, releaseDate.split("-")[0] || undefined, imdbId),
  ]);

  if (!imdbId && ratings.imdbId) {
    imdbId = ratings.imdbId;
  }
  if (!imdbId) {
    imdbId = await fetchCinemetaId(
      title,
      mediaType,
      releaseDate.split("-")[0] || undefined
    );
  }

  const rawRuntime =
    typeof (data as any).runtime === "number" && (data as any).runtime > 0
      ? (data as any).runtime
      : (details.runtime ?? ratings.runtime ?? null);

  const rawSeasons =
    typeof (data as any).number_of_seasons === "number" &&
    (data as any).number_of_seasons > 0
      ? (data as any).number_of_seasons
      : (details.number_of_seasons ??
        (Array.isArray((data as any).seasons)
          ? (data as any).seasons.filter((s: any) => s.season_number > 0)
              .length || (data as any).seasons.length
          : null) ??
        ratings.totalSeasons ??
        null);

  return {
    id,
    title,
    media_type: mediaType,
    release_date: releaseDate,
    overview: data.overview ?? "",
    poster_path: data.poster_path ?? null,
    vote_average: data.vote_average ?? 0,
    vote_count: data.vote_count ?? 0,
    backdrop_path: data.backdrop_path ?? null,
    original_language: data.original_language || "",
    genres: details.genres,
    director: details.director,
    directors: details.directors,
    cast: details.cast,
    providers,
    imdb_rating: ratings.imdb,
    rotten_tomatoes: ratings.rt,
    imdb_id: imdbId,
    trailer_key: pickTrailerKey(data.videos),
    runtime: rawRuntime ?? null,
    number_of_seasons: rawSeasons ?? null,
  };
}

export async function fetchWatchProviders(
  id: number,
  mediaType: MediaType,
  title?: string | string[]
): Promise<WatchProvider[]> {
  const url = `https://api.themoviedb.org/3/${mediaType}/${id}/watch/providers?api_key=${TMDB_API_KEY}`;
  try {
    const titles = Array.isArray(title) ? title : title ? [title] : [];
    const primaryTitle = titles[0] || "";

    const [tmdbRes, jwOffers] = await Promise.all([
      fetchWithTimeout(url, TMDB_TIMEOUT_MS),
      titles.length > 0
        ? fetchCombinedJustWatchOffers(id, mediaType, titles)
        : Promise.resolve([]),
    ]);

    const data = (await tmdbRes.json()) as TmdbWatchProvidersResponse;
    const countryData = data.results?.IN || data.results?.US;
    const tmdbFallbackLink = countryData?.link;

    const mapList = (
      list:
        | {
            provider_id: number;
            provider_name: string;
            logo_path: string;
          }[]
        | undefined,
      type: "flatrate" | "rent" | "buy"
    ): WatchProvider[] =>
      (list || []).map((p) => {
        const link = resolveDirectProviderLink(
          p.provider_name,
          type,
          jwOffers,
          primaryTitle,
          tmdbFallbackLink
        );
        return {
          name: p.provider_name,
          logo: p.logo_path,
          type,
          ...(link ? { link } : {}),
        };
      });

    const flatrate = mapList(countryData?.flatrate, "flatrate");
    const rent = mapList(countryData?.rent, "rent");
    const buy = mapList(countryData?.buy, "buy");

    return [...flatrate, ...rent, ...buy];
  } catch {
    return [];
  }
}

export async function fetchOmdbRatings(
  title: string,
  year: string | undefined,
  imdbId?: string | null
): Promise<Ratings> {
  const parseRatings = (data: OmdbResponse): Ratings => {
    let imdb: string | null = null;
    let rt: string | null = null;

    if (data.imdbRating && data.imdbRating !== "N/A") {
      imdb = data.imdbRating;
    }

    if (Array.isArray(data.Ratings)) {
      for (const r of data.Ratings) {
        if (r.Source === "Internet Movie Database" && r.Value) {
          imdb = r.Value.split("/")[0] || imdb;
        }
        if (r.Source === "Rotten Tomatoes" && r.Value) {
          rt = r.Value.replace("%", "").trim() || null;
        }
      }
    }

    const foundId =
      data.imdbID && /^tt\d+$/i.test(data.imdbID.trim())
        ? data.imdbID.trim()
        : null;

    let omdbRuntime: number | null = null;
    if (data.Runtime && data.Runtime !== "N/A") {
      const match = data.Runtime.match(/^(\d+)/);
      if (match) omdbRuntime = parseInt(match[1], 10);
    }

    let omdbSeasons: number | null = null;
    if (data.totalSeasons && data.totalSeasons !== "N/A") {
      const match = data.totalSeasons.match(/^(\d+)/);
      if (match) omdbSeasons = parseInt(match[1], 10);
    }

    return {
      imdb,
      rt,
      imdbId: foundId,
      runtime: omdbRuntime,
      totalSeasons: omdbSeasons,
    };
  };

  const executeOmdbQuery = async (
    queryUrl: string
  ): Promise<OmdbResponse | null> => {
    try {
      const res = await fetchWithTimeout(queryUrl, 5000);
      if (!res.ok) return null;
      return (await res.json()) as OmdbResponse;
    } catch {
      return null;
    }
  };

  // 1. Try exact IMDb ID lookup first if available
  if (imdbId && /^tt\d+$/i.test(imdbId.trim())) {
    const idUrl = `https://www.omdbapi.com/?i=${encodeURIComponent(imdbId.trim())}&apikey=${OMDB_API_KEY}`;
    const idData = await executeOmdbQuery(idUrl);
    if (idData && idData.Response !== "False") {
      return parseRatings(idData);
    }
  }

  // 2. Try title + year lookup
  const cleanYear =
    year && year !== "undefined" && year.trim() ? year.trim() : undefined;
  const buildTitleUrl = (y?: string) => {
    const params = new URLSearchParams();
    params.set("t", title);
    if (y) params.set("y", y);
    params.set("apikey", OMDB_API_KEY);
    return `https://www.omdbapi.com/?${params.toString()}`;
  };

  const titleData = await executeOmdbQuery(buildTitleUrl(cleanYear));
  if (titleData && titleData.Response !== "False") {
    return parseRatings(titleData);
  }

  // 3. Fallback: retry title without year if year search failed
  if (cleanYear) {
    const titleOnlyData = await executeOmdbQuery(buildTitleUrl(undefined));
    if (titleOnlyData && titleOnlyData.Response !== "False") {
      return parseRatings(titleOnlyData);
    }
  }

  return { imdb: null, rt: null };
}

function formatTmdbResult(
  result: TmdbRawResult,
  mediaType: MediaType
): BasicTmdbResult | null {
  if (!result) return null;
  return {
    id: result.id,
    title: result.title || result.name || "",
    release_date: result.release_date || result.first_air_date || "",
    overview: result.overview || "",
    poster_path: result.poster_path || "",
    vote_average: result.vote_average || 0,
    media_type: mediaType,
    original_language: result.original_language || "",
    genres: result.genre_ids
      ? result.genre_ids.map((id) => GENRE_MAP[id]).filter(Boolean)
      : [],
    vote_count: result.vote_count ?? 0,
    backdrop_path: result.backdrop_path ?? null,
  };
}
