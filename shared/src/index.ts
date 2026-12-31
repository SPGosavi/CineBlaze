/**
 * The HTTP contract between the Express API (`backend/`) and its consumers
 * (`web/`, and any future client).
 *
 * Scope rule: a type belongs here only if it crosses the network boundary.
 * Shapes that are private to one side stay there — the raw TMDB/OMDb/Groq
 * response types live in `backend/src/types/index.ts`, and React prop types
 * live beside their components in `web/`.
 */

// ─── Media ──────────────────────────────────────────────────────────────────

export const MEDIA_TYPES = ["movie", "tv"] as const;

export type MediaType = (typeof MEDIA_TYPES)[number];

/**
 * Narrows an untrusted string to a MediaType.
 *
 * Exists because `/[mediaType]/[id]` takes its segment straight from the URL,
 * so "movie" and "tv" have to be re-established at the boundary rather than
 * assumed.
 */
export function isMediaType(value: unknown): value is MediaType {
  return (
    typeof value === "string" &&
    (MEDIA_TYPES as readonly string[]).includes(value)
  );
}

/** Minimal TMDB result after formatting (formatBasicTmdbResult / formatTmdbResult) */
export interface BasicTmdbResult {
  id: number;
  title: string;
  release_date?: string;
  overview?: string;
  poster_path: string | null;
  vote_average?: number;
  media_type: MediaType;
  genres?: string[];
  /** Raw ISO 639-1 code from TMDB, e.g. "hi", "en". Not a display name. */
  original_language?: string;
  /** TMDB vote count — how much to trust vote_average. */
  vote_count?: number;
  /** TMDB backdrop path, used for the detail-page hero. */
  backdrop_path?: string | null;
}

/** A TMDB person reduced to what a link needs. */
export interface PersonRef {
  id: number;
  name: string;
}

/** Streaming provider info from TMDB watch/providers endpoint */
export interface WatchProvider {
  name: string;
  logo: string;
  /**
   * JustWatch deep link for the title, not the provider. TMDB returns one
   * link per country, so every provider on a title shares the same URL.
   * Optional: entries written to Firestore before this field existed lack it.
   */
  link?: string;
  /** Monetization type: subscription (flatrate), rent, or buy */
  type?: "flatrate" | "rent" | "buy";
}

/** OMDb ratings (IMDb + Rotten Tomatoes) */
export interface Ratings {
  imdb: string | null;
  rt: string | null;
  imdbId?: string | null;
  /** Fallback runtime in minutes from OMDb, if present */
  runtime?: number | null;
  /** Fallback total seasons count from OMDb, if present */
  totalSeasons?: number | null;
}

/** TMDB detail extras (genres, director, cast, runtime/seasons) from /movie|tv/{id}?append_to_response=credits */
export interface TmdbDetails {
  genres: string[];
  director: string;
  /** Directors (movies) or creators (TV) with TMDB person ids. */
  directors: PersonRef[];
  cast: string[];
  /** Runtime in minutes (movies only). */
  runtime?: number | null;
  /** Number of seasons (TV series only). */
  number_of_seasons?: number | null;
}

/** Fully enriched media item — the "final form" returned to the frontend */
export interface EnrichedMedia extends BasicTmdbResult {
  director?: string;
  cast?: string[];
  imdb_rating: string | null;
  rotten_tomatoes: string | null;
  imdb_id?: string | null;
  providers?: WatchProvider[];
  /** YouTube video key for the official trailer, if available */
  trailer_key?: string | null;
  /** Runtime in minutes (movies only). */
  runtime?: number | null;
  /** Number of seasons (TV series only). */
  number_of_seasons?: number | null;
  /** Directors (movies) or creators (TV) with TMDB person ids. `director` stays the display string. */
  directors?: PersonRef[];
  /** True when TMDB lists the movie under /movie/now_playing for a configured region. Movies only. */
  in_theaters?: boolean;
  /** AI search: one short sentence explaining why this matched. */
  match_reason?: string | null;
  /** AI search: "exact" = the model's identification, "related" = a TMDB fill-in. */
  match_kind?: "exact" | "related";
}

/** Partial enrichment returned by fetchEnrichedDataById (no ratings/poster/overview) */
export interface PartialEnrichedMedia {
  id: number;
  media_type: MediaType;
  genres: string[];
  director: string;
  directors: PersonRef[];
  cast: string[];
  providers?: WatchProvider[];
  /** Runtime in minutes (movies only). */
  runtime?: number | null;
  /** Number of seasons (TV series only). */
  number_of_seasons?: number | null;
}

// ─── Watchlist ──────────────────────────────────────────────────────────────

export const WATCHLIST_STATUSES = ["want", "watching", "watched"] as const;

export type WatchlistStatus = (typeof WATCHLIST_STATUSES)[number];

/**
 * A watchlist entry as stored in Firestore.
 *
 * Every field is required here even though older documents may be missing
 * some, because `sanitizeMedia` is the only way an item reaches the UI and it
 * fills in every default. Treating the stored shape as complete is what lets
 * components drop their defensive checks.
 */
export interface WatchlistItem extends EnrichedMedia {
  status: WatchlistStatus;
  addedAt: number;
  genres: string[];
  cast: string[];
  providers: WatchProvider[];
  director: string;
  directors: PersonRef[];
  release_date: string;
  overview: string;
  vote_average: number;
  original_language: string;
  runtime: number | null;
  number_of_seasons: number | null;
}

/**
 * A media item that has been through `sanitizeMedia`.
 *
 * Same guarantees as WatchlistItem, minus the watchlist-only bookkeeping.
 */
export type SanitizedMedia = Omit<WatchlistItem, "status" | "addedAt"> & {
  status?: WatchlistStatus;
  addedAt?: number;
};

// ─── AI ─────────────────────────────────────────────────────────────────────

export const SEARCH_MODES = ["ai", "direct", "recommend"] as const;

export type SearchMode = (typeof SEARCH_MODES)[number];

/**
 * Narrows an untrusted value to a valid SearchMode ("ai", "direct", "recommend").
 */
export function isSearchMode(value: unknown): value is SearchMode {
  return (
    typeof value === "string" &&
    (SEARCH_MODES as readonly string[]).includes(value as SearchMode)
  );
}

export const MOOD_TAGS = [
  "dark-mysterious",
  "feel-good",
  "mind-bending",
  "heartwarming",
  "intense-thrilling",
  "nostalgic",
  "adventurous",
  "romantic",
  "thought-provoking",
  "funny-lighthearted",
  "eerie-unsettling",
  "epic",
] as const;

export type MoodTag = (typeof MOOD_TAGS)[number];

/**
 * Narrows an untrusted value to a valid MoodTag.
 */
export function isMoodTag(value: unknown): value is MoodTag {
  return (
    typeof value === "string" &&
    (MOOD_TAGS as readonly string[]).includes(value as MoodTag)
  );
}

/** Output of extractStructuredParams — decomposed user query */
export interface StructuredParams {
  language: string | null;
  genres: string[];
  actors: string[];
  directors: string[];
  plot_keywords: string | null;
  mood_tags: MoodTag[];
  media_types: MediaType[];
  era: string | null;
  is_generic: boolean;
  /** Genres the user explicitly ruled out ("not horror"). */
  exclude_genres?: string[];
  /** Upper runtime bound in minutes ("under 2 hours"). */
  max_runtime?: number | null;
  /** Streaming platforms named in the query ("on netflix"). Lower-case keys. */
  providers?: string[];
}

/** A single title suggestion from the LLM */
export interface AiSuggestion {
  title: string;
  year: string;
  media_type?: MediaType;
  /** Model confidence, 0–1. */
  confidence?: number;
  /** One short sentence on why it matches. */
  reason?: string;
}

// ─── Requests ───────────────────────────────────────────────────────────────

/** POST /api/find-movies */
export interface FindMoviesRequest {
  description: string;
  mode?: Exclude<SearchMode, "direct">;
}

/** POST /api/direct-search */
export interface DirectSearchRequest {
  query: string;
}

/** POST /api/get-similar */
export interface GetSimilarRequest {
  /** TMDB id of the source title. When present the server skips a title search. */
  id?: number;
  title: string;
  media_type: MediaType;
  year?: string;
  genres?: string[];
  overview?: string;
  cast?: string[];
  director?: string;
  original_language?: string;
}

/** POST /api/media-details */
export interface MediaDetailsRequest {
  id?: number;
  title?: string;
  year?: string;
  media_type: MediaType;
}

/** POST /api/media-extras */
export interface MediaExtrasRequest {
  id: number;
  media_type: MediaType;
}

/** POST /api/search-selection */
export interface SearchSelectionRequest {
  query: string;
  selectedResultId: number;
}

export type UserEventAction = "searched" | "viewed" | "watchlisted" | "watched";

/** POST /api/events */
export interface UserEventRequest {
  action: UserEventAction;
  tmdbId: number;
  mediaType: MediaType;
  title: string;
  genres?: string[];
  /** Optional ISO 639-1 language code, e.g. "en", "ta". */
  languageCode?: string;
  /** Optional release year, e.g. 2019. */
  releaseYear?: number;
  /** Optional TMDB vote average (0-10). */
  voteAverage?: number;
}

// ─── Responses ──────────────────────────────────────────────────────────────

/** POST /api/find-movies */
export interface MoviesResponse {
  movies: EnrichedMedia[];
  /** Direct search only: people whose names match the query. */
  people?: PersonSummary[];
}

/** POST /api/get-similar */
export interface SimilarResponse {
  similar: EnrichedMedia[];
}

/** GET /api/trending/* (TMDB-shaped). Shelves: all, indian, anime, netflix, prime, hotstar. */
export interface TrendingResponse {
  results: EnrichedMedia[];
}

/** POST /api/media-extras */
export interface MediaExtrasResponse {
  providers?: WatchProvider[];
}

/** POST /api/search-selection */
export interface SearchSelectionResponse {
  recorded: boolean;
}

/** GET /api/for-you */
export interface ForYouResponse {
  recommendations: EnrichedMedia[];
  reason: string;
  profileUsed: boolean;
}

/**
 * The error body the API returns on a non-2xx.
 *
 * Only `error` is always present; `status` is echoed back on the 429 path so
 * the client can distinguish a rate limit from a generic failure without
 * reading the HTTP status twice.
 */
export interface ApiErrorResponse {
  error: string;
  status?: number;
}

// ─── Browse ─────────────────────────────────────────────────────────────────

export const BROWSE_SORTS = [
  "popular",
  "top_rated",
  "newest",
  "oldest",
] as const;
export type BrowseSort = (typeof BROWSE_SORTS)[number];

export const DECADES = [
  "2020s",
  "2010s",
  "2000s",
  "1990s",
  "1980s",
  "1970s",
  "older",
] as const;
export type Decade = (typeof DECADES)[number];

export interface BrowseFilters {
  type: MediaType;
  sort: BrowseSort;
  decade?: Decade;
  /** ISO 639-1, e.g. "hi". */
  lang?: string;
  /** 0–10 */
  minTmdb?: number;
  /** 0–10 */
  minImdb?: number;
  /** 0–100 */
  minRt?: number;
  /** TMDB page cursor, 1–50. */
  page: number;
}

/** GET /api/browse/genre/:slug */
export interface BrowseResponse {
  genre: { slug: string; label: string; description: string };
  results: EnrichedMedia[];
  filters: BrowseFilters;
  /** Next TMDB page cursor, or null when exhausted. */
  nextPage: number | null;
  /** TMDB's total when no post-filter (IMDb/RT) is active; null otherwise. */
  totalResults: number | null;
  /** Human-readable caveats about how the results were produced. */
  notes: string[];
}

// ─── People ─────────────────────────────────────────────────────────────────

export const PERSON_ROLES = [
  "directing",
  "acting",
  "writing",
  "producing",
] as const;
export type PersonRole = (typeof PERSON_ROLES)[number];

export function isPersonRole(value: unknown): value is PersonRole {
  return (
    typeof value === "string" &&
    (PERSON_ROLES as readonly string[]).includes(value)
  );
}

export interface PersonDetails {
  id: number;
  name: string;
  profile_path: string | null;
  biography: string;
  birthday: string | null;
  deathday: string | null;
  place_of_birth: string | null;
  known_for_department: string;
  imdb_id: string | null;
}

export interface FilmographyEntry extends EnrichedMedia {
  /** Jobs on this title, e.g. ["Director", "Writer"]. Empty for acting credits. */
  jobs: string[];
  character?: string | null;
  popularity: number;
}

/** GET /api/person/:id */
export interface PersonResponse {
  person: PersonDetails;
  role: PersonRole;
  availableRoles: PersonRole[];
  knownFor: FilmographyEntry[];
  filmography: FilmographyEntry[];
  stats: {
    count: number;
    firstYear: number | null;
    latestYear: number | null;
    avgTmdb: number | null;
  };
}

/** GET /api/person/lookup?name=&role= */
export interface PersonLookupResponse {
  id: number | null;
}

/** Optional people strip on direct search. */
export interface PersonSummary {
  id: number;
  name: string;
  profile_path: string | null;
  department: string;
  known_for: string[];
}

// ─── Suggestions ────────────────────────────────────────────────────────────

export type Suggestion =
  | {
      kind: "title";
      id: number;
      media_type: MediaType;
      title: string;
      year: string;
      poster_path: string | null;
    }
  | {
      kind: "person";
      id: number;
      name: string;
      profile_path: string | null;
      department: string;
    };

/** GET /api/suggest?q= */
export interface SuggestResponse {
  suggestions: Suggestion[];
}

export * from "./genres.js";
