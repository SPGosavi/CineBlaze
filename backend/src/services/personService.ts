import * as cache from "../cache/index.js";
import { CacheKeys } from "../cache/index.js";
import { TMDB_API_KEY, TMDB_MAX_RETRIES, TMDB_TIMEOUT_MS } from "../config.js";
import { fetchWithTimeout } from "../utils/http.js";
import { mapSettledLimit } from "../utils/concurrency.js";
import { sleep, backoffDelay, isRetryableStatus } from "../utils/retry.js";
import { childLogger } from "../utils/logger.js";
import {
  fetchRatings,
  fetchTmdb,
  formatBasicTmdbResult,
  titleSimilarity,
} from "./tmdbService.js";
import type {
  FilmographyEntry,
  MediaType,
  PersonResponse,
  PersonRole,
  TmdbRawResult,
} from "../types/index.js";

const log = childLogger("person");

const PERSON_TTL_SECONDS = 86_400;
const LOOKUP_TTL_SECONDS = 7 * 86_400;
/** OMDb is 1,000 requests/day on the free key; cap per filmography. */
export const MAX_RATED_ENTRIES = 60;

interface RawCredit extends TmdbRawResult {
  media_type?: string;
  job?: string;
  department?: string;
  character?: string;
  popularity?: number;
  vote_count?: number;
}

interface RawPerson {
  id: number;
  name: string;
  profile_path?: string | null;
  biography?: string;
  birthday?: string | null;
  deathday?: string | null;
  place_of_birth?: string | null;
  known_for_department?: string;
  imdb_id?: string | null;
  external_ids?: { imdb_id?: string | null };
  combined_credits?: { cast?: RawCredit[]; crew?: RawCredit[] };
}

const DEPARTMENT_TO_ROLE: Record<string, PersonRole> = {
  Directing: "directing",
  Acting: "acting",
  Writing: "writing",
  Production: "producing",
};

const SELF_APPEARANCE = /\b(self|himself|herself|themselves)\b/i;
/** Talk and News — appearances, not filmography. */
const NON_FILMOGRAPHY_GENRES = new Set([10767, 10763]);

function isDirectingCredit(credit: RawCredit): boolean {
  return (
    credit.job === "Director" ||
    credit.job === "Co-Director" ||
    (credit.media_type === "tv" && credit.job === "Creator")
  );
}

function creditsForRole(raw: RawPerson, role: PersonRole): RawCredit[] {
  const cast = raw.combined_credits?.cast ?? [];
  const crew = raw.combined_credits?.crew ?? [];
  switch (role) {
    case "directing":
      return crew.filter(isDirectingCredit);
    case "writing":
      return crew.filter((c) => c.department === "Writing");
    case "producing":
      return crew.filter((c) => c.department === "Production");
    case "acting":
      return cast.filter(
        (c) =>
          !SELF_APPEARANCE.test(c.character ?? "") &&
          !(c.genre_ids ?? []).some((g) => NON_FILMOGRAPHY_GENRES.has(g))
      );
  }
}

/** Roles this person actually has credits for, in display order. */
export function availableRolesFor(raw: RawPerson): PersonRole[] {
  return (["directing", "acting", "writing", "producing"] as const).filter(
    (role) => creditsForRole(raw, role).length > 0
  );
}

export function resolveRole(
  raw: RawPerson,
  requested?: PersonRole
): PersonRole | null {
  const available = availableRolesFor(raw);
  if (available.length === 0) return null;
  if (requested && available.includes(requested)) return requested;
  const fromDepartment = DEPARTMENT_TO_ROLE[raw.known_for_department ?? ""];
  if (fromDepartment && available.includes(fromDepartment)) {
    return fromDepartment;
  }
  return available[0];
}

const releaseOf = (entry: { release_date?: string }) =>
  entry.release_date ?? "";

/**
 * Collapses duplicate credits (a director who also wrote, an actor credited
 * twice) into one entry with every job, then orders newest first with
 * undated — announced or in production — titles at the top.
 */
export function buildFilmography(
  credits: RawCredit[],
  role: PersonRole,
  personName: string
): FilmographyEntry[] {
  const byKey = new Map<string, FilmographyEntry>();

  for (const credit of credits) {
    const type: MediaType = credit.media_type === "tv" ? "tv" : "movie";
    const key = `${type}:${credit.id}`;
    const existing = byKey.get(key);

    if (existing) {
      if (credit.job && !existing.jobs.includes(credit.job)) {
        existing.jobs.push(credit.job);
      }
      if (!existing.character && credit.character) {
        existing.character = credit.character;
      }
      continue;
    }

    const basic = formatBasicTmdbResult(credit, type);
    if (!basic) continue;

    byKey.set(key, {
      ...basic,
      imdb_rating: null,
      rotten_tomatoes: null,
      director: role === "directing" ? personName : "Unknown",
      jobs: credit.job ? [credit.job] : [],
      character: credit.character || null,
      popularity: credit.popularity ?? 0,
    });
  }

  return [...byKey.values()].sort((a, b) => {
    const ad = releaseOf(a);
    const bd = releaseOf(b);
    if (!ad && bd) return -1;
    if (ad && !bd) return 1;
    return bd.localeCompare(ad);
  });
}

function knownForScore(entry: FilmographyEntry): number {
  const votes = entry.vote_count ?? 0;
  if (votes < 50) return entry.popularity / 1000;
  return votes * (entry.vote_average ?? 0);
}

function statsFor(entries: FilmographyEntry[]): PersonResponse["stats"] {
  const years = entries
    .map((e) => Number(releaseOf(e).slice(0, 4)))
    .filter((y) => Number.isInteger(y) && y > 1800);
  const rated = entries.filter(
    (e) => (e.vote_count ?? 0) >= 20 && (e.vote_average ?? 0) > 0
  );
  const avg =
    rated.length > 0
      ? rated.reduce((sum, e) => sum + (e.vote_average ?? 0), 0) / rated.length
      : null;
  return {
    count: entries.length,
    firstYear: years.length ? Math.min(...years) : null,
    latestYear: years.length ? Math.max(...years) : null,
    avgTmdb: avg === null ? null : Math.round(avg * 10) / 10,
  };
}

async function fetchRawPerson(id: number): Promise<RawPerson | null> {
  const url = `https://api.themoviedb.org/3/person/${id}?api_key=${TMDB_API_KEY}&language=en-US&append_to_response=combined_credits,external_ids`;
  for (let attempt = 1; attempt <= TMDB_MAX_RETRIES; attempt++) {
    try {
      const res = await fetchWithTimeout(url, TMDB_TIMEOUT_MS);
      if (res.status === 404) return null;
      if (!res.ok) {
        if (isRetryableStatus(res.status) && attempt < TMDB_MAX_RETRIES) {
          await sleep(backoffDelay(attempt));
          continue;
        }
        throw new Error(`TMDB person ${res.status}`);
      }
      return (await res.json()) as RawPerson;
    } catch (error) {
      if (attempt < TMDB_MAX_RETRIES) {
        await sleep(backoffDelay(attempt));
        continue;
      }
      throw error;
    }
  }
  return null;
}

/** Adds IMDb/RT ratings to the most popular entries, within the OMDb budget. */
async function rateEntries(entries: FilmographyEntry[]): Promise<void> {
  const targets = [...entries]
    .filter((e) => releaseOf(e))
    .sort((a, b) => b.popularity - a.popularity)
    .slice(0, MAX_RATED_ENTRIES);

  await mapSettledLimit(targets, async (entry) => {
    const ratings = await fetchRatings(
      entry.title,
      releaseOf(entry).slice(0, 4) || undefined
    );
    entry.imdb_rating = ratings.imdb;
    entry.rotten_tomatoes = ratings.rt;
    entry.imdb_id = ratings.imdbId ?? null;
  });
}

/**
 * A person page: bio, the filmography for one role, and a "known for" row.
 * Returns null when TMDB has no such person.
 */
export async function fetchPerson(
  id: number,
  requestedRole?: PersonRole
): Promise<PersonResponse | null> {
  const raw = await fetchRawPerson(id);
  if (!raw) return null;

  const role = resolveRole(raw, requestedRole) ?? "acting";
  const filmography = buildFilmography(
    creditsForRole(raw, role),
    role,
    raw.name
  );
  await rateEntries(filmography);

  const knownFor = [...filmography]
    .filter((e) => releaseOf(e))
    .sort((a, b) => knownForScore(b) - knownForScore(a))
    .slice(0, 8);

  return {
    person: {
      id: raw.id,
      name: raw.name,
      profile_path: raw.profile_path ?? null,
      biography: raw.biography ?? "",
      birthday: raw.birthday ?? null,
      deathday: raw.deathday ?? null,
      place_of_birth: raw.place_of_birth ?? null,
      known_for_department: raw.known_for_department ?? "",
      imdb_id: raw.imdb_id ?? raw.external_ids?.imdb_id ?? null,
    },
    role,
    availableRoles: availableRolesFor(raw),
    knownFor,
    filmography,
    stats: statsFor(filmography),
  };
}

/** Cached wrapper used by the controller and direct search. */
export async function getPerson(
  id: number,
  role?: PersonRole
): Promise<PersonResponse | null> {
  const key = CacheKeys.person(id, role ?? "default");
  const cached = await cache.get<PersonResponse>(key);
  if (cached) return cached;

  const person = await fetchPerson(id, role);
  if (person) await cache.set(key, person, PERSON_TTL_SECONDS);
  return person;
}

interface PersonSearchResult {
  id: number;
  name: string;
  popularity?: number;
  known_for_department?: string;
}

/**
 * Resolves a display name to a TMDB person id.
 *
 * Used for cards that predate stored person ids and for TV creator strings.
 * Prefers a result in the requested department, then popularity. Returns
 * null when nobody matches; throws when TMDB itself fails, so callers can
 * tell an outage from a missing person.
 */
export async function lookupPersonId(
  name: string,
  role?: PersonRole
): Promise<number | null> {
  const key = CacheKeys.personLookup(name, role ?? "any");
  const cached = await cache.get<{ id: number | null }>(key);
  if (cached) return cached.id;

  try {
    const data = (await fetchTmdb(
      `https://api.themoviedb.org/3/search/person?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(name)}&language=en-US&page=1`
    )) as unknown as { results?: PersonSearchResult[] };

    const wantedDepartment = Object.entries(DEPARTMENT_TO_ROLE).find(
      ([, r]) => r === role
    )?.[0];

    const ranked = (data.results ?? [])
      .map((p) => ({ p, similarity: titleSimilarity(name, p.name) }))
      .filter(({ similarity }) => similarity >= 0.85)
      .sort((a, b) => {
        const aDept = a.p.known_for_department === wantedDepartment ? 1 : 0;
        const bDept = b.p.known_for_department === wantedDepartment ? 1 : 0;
        if (aDept !== bDept) return bDept - aDept;
        if (b.similarity !== a.similarity) return b.similarity - a.similarity;
        return (b.p.popularity ?? 0) - (a.p.popularity ?? 0);
      });

    const id = ranked[0]?.p.id ?? null;
    await cache.set(key, { id }, LOOKUP_TTL_SECONDS);
    return id;
  } catch (error) {
    log.warn({ name, err: (error as Error).message }, "Person lookup failed");
    throw error;
  }
}
