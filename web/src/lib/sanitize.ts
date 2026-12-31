import type {
  MediaType,
  PersonRef,
  SanitizedMedia,
  WatchProvider,
  WatchlistStatus,
} from "@cineblaze/shared";
import { isMediaType } from "@cineblaze/shared";

const asString = (value: unknown): string =>
  typeof value === "string" ? value : "";

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];

const asProviders = (value: unknown): WatchProvider[] =>
  Array.isArray(value)
    ? value.flatMap((entry) => {
        if (typeof entry !== "object" || entry === null) return [];
        const candidate = entry as Record<string, unknown>;
        if (typeof candidate.name !== "string") return [];
        const validTypes = ["flatrate", "rent", "buy"] as const;
        const type =
          typeof candidate.type === "string" &&
          (validTypes as readonly string[]).includes(candidate.type)
            ? (candidate.type as "flatrate" | "rent" | "buy")
            : undefined;
        return [
          {
            name: candidate.name,
            logo: typeof candidate.logo === "string" ? candidate.logo : "",
            ...(typeof candidate.link === "string" && candidate.link
              ? { link: candidate.link }
              : {}),
            ...(type ? { type } : {}),
          },
        ];
      })
    : [];

const asStatus = (value: unknown): WatchlistStatus =>
  value === "watching" || value === "watched" ? value : "want";

const asPeople = (value: unknown): PersonRef[] =>
  Array.isArray(value)
    ? value.flatMap((entry) => {
        if (typeof entry !== "object" || entry === null) return [];
        const candidate = entry as Record<string, unknown>;
        return typeof candidate.id === "number" &&
          typeof candidate.name === "string" &&
          candidate.name
          ? [{ id: candidate.id, name: candidate.name }]
          : [];
      })
    : [];

const asMediaType = (value: unknown): MediaType =>
  isMediaType(value) ? value : "movie";

const asNumber = (value: unknown): number | null => {
  if (typeof value === "number" && !Number.isNaN(value) && value > 0) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = parseInt(value, 10);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  return null;
};

/**
 * Normalises a media item so components can rely on every field being present
 * and correctly typed.
 *
 * Takes `unknown` on purpose. This is the boundary where untrusted data
 * becomes a `SanitizedMedia`, and items arrive from three sources with three
 * levels of trust: the API (well-formed), Firestore (possibly written by an
 * older version of the app), and raw TMDB-ish payloads that still use `name`
 * and `first_air_date` instead of `title` and `release_date`. A narrower
 * parameter type would only push `as` casts out to every call site.
 *
 * Unknown extra fields are dropped rather than spread through, so "sanitized"
 * means exactly the fields declared here — nothing arbitrary from Firestore
 * reaches a component.
 */
export function sanitizeMedia(input: unknown): SanitizedMedia | null {
  if (typeof input !== "object" || input === null) return null;

  const item = input as Record<string, unknown>;
  if (typeof item.id !== "number") return null;

  return {
    id: item.id,
    title: asString(item.title) || asString(item.name) || "Untitled",
    release_date: asString(item.release_date) || asString(item.first_air_date),
    media_type: asMediaType(item.media_type),
    poster_path: typeof item.poster_path === "string" ? item.poster_path : null,
    overview: asString(item.overview),
    vote_average: typeof item.vote_average === "number" ? item.vote_average : 0,
    genres: asStringArray(item.genres),
    cast: asStringArray(item.cast),
    providers: asProviders(item.providers),
    director: asString(item.director) || "Unknown",
    directors: asPeople(item.directors),
    original_language: asString(item.original_language),
    imdb_rating: asString(item.imdb_rating) || null,
    rotten_tomatoes: asString(item.rotten_tomatoes) || null,
    imdb_id: asString(item.imdb_id) || null,
    status: asStatus(item.status),
    addedAt: typeof item.addedAt === "number" ? item.addedAt : 0,
    trailer_key: asString(item.trailer_key) || null,
    runtime: asNumber(item.runtime),
    number_of_seasons: asNumber(item.number_of_seasons),
    vote_count: typeof item.vote_count === "number" ? item.vote_count : 0,
    backdrop_path:
      typeof item.backdrop_path === "string" && item.backdrop_path
        ? item.backdrop_path
        : null,
    ...(typeof item.in_theaters === "boolean"
      ? { in_theaters: item.in_theaters }
      : {}),
    ...(typeof item.match_reason === "string" && item.match_reason
      ? { match_reason: item.match_reason }
      : {}),
    ...(item.match_kind === "exact" || item.match_kind === "related"
      ? { match_kind: item.match_kind }
      : {}),
  };
}

/** Maps a list, dropping anything that could not be normalised. */
export function sanitizeMediaList(input: unknown): SanitizedMedia[] {
  if (!Array.isArray(input)) return [];
  return input
    .map(sanitizeMedia)
    .filter((item): item is SanitizedMedia => item !== null);
}

/** `"2019-10-04"` -> `"2019"`. Returns "N/A" when there is no date at all. */
export function releaseYear(
  item: Pick<SanitizedMedia, "release_date">
): string {
  return item.release_date.split("-")[0] || "N/A";
}

/** OMDb writes the literal string "N/A" rather than omitting the field. */
export function displayRating(value: string | null | undefined): string | null {
  return value && value !== "N/A" ? value : null;
}

/** Formats runtime in minutes to human readable string (e.g. 135 -> "2h 15m", 45 -> "45m"). */
export function formatRuntime(
  minutes: number | null | undefined
): string | null {
  if (!minutes || minutes <= 0) return null;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}

/** Formats number of seasons (e.g. 1 -> "1 Season", 3 -> "3 Seasons"). */
export function formatSeasons(
  seasons: number | null | undefined
): string | null {
  if (!seasons || seasons <= 0) return null;
  return `${seasons} ${seasons === 1 ? "Season" : "Seasons"}`;
}

/** Days a movie is assumed to still be in cinemas after release. */
const THEATRICAL_WINDOW_DAYS = 45;

/**
 * True when a title is probably still in cinemas.
 *
 * A heuristic rather than a TMDB `/release_dates` lookup, which would cost an
 * extra upstream call per detail render for a label. The absence of any
 * flatrate provider is the strongest signal: TMDB surfaces nothing under
 * `watch/providers` for a title that has not reached streaming, which is
 * exactly why the section used to disappear for new releases.
 *
 * Movies only — a TV series has no theatrical run.
 */
export function isInTheatres(
  item: Pick<SanitizedMedia, "media_type" | "release_date" | "providers"> & {
    in_theaters?: boolean;
  },
  now: number = Date.now()
): boolean {
  if (item.media_type !== "movie") return false;
  // TMDB's now-playing list, when the API supplied it, beats the heuristic.
  if (typeof item.in_theaters === "boolean") return item.in_theaters;
  // If subscription streaming is already available, it is not in theatres
  const hasStreaming = item.providers.some(
    (p) => p.type === "flatrate" || !p.type
  );
  if (hasStreaming) return false;
  if (!item.release_date) return false;

  const released = Date.parse(item.release_date);
  if (Number.isNaN(released)) return false;

  const ageDays = (now - released) / 86_400_000;
  return ageDays >= 0 && ageDays <= THEATRICAL_WINDOW_DAYS;
}

/**
 * True when a movie has a future release date and has not premiered yet.
 *
 * Like `isInTheatres`, this is a heuristic that avoids extra upstream calls.
 * If subscription streaming is already available, it cannot be upcoming.
 *
 * Movies only — a TV series does not follow theatrical release scheduling.
 */
export function isUpcomingMovie(
  item: Pick<SanitizedMedia, "media_type" | "release_date"> & {
    providers?: WatchProvider[];
  },
  now: number = Date.now()
): boolean {
  if (item.media_type !== "movie") return false;
  const hasStreaming = item.providers?.some(
    (p) => p.type === "flatrate" || !p.type
  );
  if (hasStreaming) return false;
  if (!item.release_date) return false;

  const released = Date.parse(item.release_date);
  if (Number.isNaN(released)) return false;

  if (/^\d{4}$/.test(item.release_date)) {
    const year = Number(item.release_date);
    const currentYear = new Date(now).getFullYear();
    return year >= currentYear;
  }

  return released > now;
}

export const isUpcoming = isUpcomingMovie;
