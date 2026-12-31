import * as cache from "../cache/index.js";
import { CacheKeys } from "../cache/index.js";
import { GROUNDING_SOURCE_TIMEOUT_MS, TMDB_API_KEY } from "../config.js";
import { fetchWithTimeout } from "../utils/http.js";
import { childLogger } from "../utils/logger.js";
import { GENRE_ID_MAP, LANGUAGE_MAP } from "../utils/languageMap.js";
import { titleSimilarity } from "./tmdbService.js";

const log = childLogger("people-detect");

const PERSON_DETECT_TTL_SECONDS = 7 * 24 * 3600;
const MAX_CANDIDATES = 4;
const MAX_LOOKUPS = 2;
const MIN_SIMILARITY = 0.85;
const MIN_POPULARITY = 2;

/**
 * Words that cannot be part of a name in a search query. Kept separate from
 * the keyword stopwords because those deliberately keep words like "dark".
 */
const NON_NAME_WORDS = new Set([
  ...Object.keys(GENRE_ID_MAP).flatMap((g) => g.split(/\s+/)),
  ...Object.keys(LANGUAGE_MAP),
  "a",
  "about",
  "after",
  "all",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "before",
  "best",
  "by",
  "cinema",
  "directed",
  "director",
  "directors",
  "for",
  "from",
  "good",
  "great",
  "has",
  "have",
  "he",
  "her",
  "his",
  "in",
  "is",
  "it",
  "its",
  "like",
  "me",
  "movie",
  "movies",
  "film",
  "films",
  "new",
  "no",
  "not",
  "of",
  "old",
  "on",
  "or",
  "series",
  "she",
  "show",
  "shows",
  "similar",
  "some",
  "something",
  "starring",
  "stars",
  "that",
  "the",
  "their",
  "they",
  "this",
  "to",
  "top",
  "tv",
  "was",
  "where",
  "which",
  "who",
  "with",
  "without",
  "year",
  "years",
  "recent",
  "latest",
  "classic",
  "netflix",
  "prime",
  "hotstar",
  "featuring",
  "acted",
  "actor",
  "actress",
  "web",
  "season",
  "seasons",
  "man",
  "woman",
  "boy",
  "girl",
  "kid",
  "kids",
  "story",
  "family",
  "dark",
  "funny",
  "sad",
  "scary",
  "feel",
  "good",
  "mind",
  "bending",
]);

export interface DetectedPeople {
  actors: string[];
  directors: string[];
}

/**
 * Name-like word runs from the query (genre, language and filler words break
 * a run). Each run contributes itself when it is 2-3 words long, and its
 * leading 3- and 2-word windows otherwise, so "shah rukh khan" and
 * "christopher nolan" are tried whole while "nolan space heist" still yields
 * "nolan space".
 */
export function personCandidates(query: string): string[] {
  const words = query
    .toLowerCase()
    .replace(/[^\p{L}\s'.-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

  const runs: string[][] = [];
  let current: string[] = [];
  for (const word of words) {
    if (NON_NAME_WORDS.has(word) || word.length < 2) {
      if (current.length > 0) runs.push(current);
      current = [];
    } else {
      current.push(word);
    }
  }
  if (current.length > 0) runs.push(current);

  const candidates: string[] = [];
  for (const run of runs) {
    if (run.length === 2) candidates.push(run.join(" "));
    else if (run.length >= 3) {
      candidates.push(run.slice(0, 3).join(" "), run.slice(0, 2).join(" "));
    }
  }
  return [...new Set(candidates)].slice(0, MAX_CANDIDATES);
}
interface PersonHit {
  name: string;
  department: string;
}

async function lookupCandidate(candidate: string): Promise<PersonHit | null> {
  const { value } = await cache.remember<{ hit: PersonHit | null }>(
    CacheKeys.personDetect(candidate),
    PERSON_DETECT_TTL_SECONDS,
    async () => {
      const res = await fetchWithTimeout(
        `https://api.themoviedb.org/3/search/person?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(candidate)}&include_adult=false&language=en-US&page=1`,
        GROUNDING_SOURCE_TIMEOUT_MS
      );
      if (!res.ok) throw new Error(`TMDB person search ${res.status}`);
      const data = (await res.json()) as {
        results?: {
          name: string;
          known_for_department?: string;
          popularity?: number;
        }[];
      };
      const top = data.results?.[0];
      const hit =
        top &&
        titleSimilarity(candidate, top.name) >= MIN_SIMILARITY &&
        (top.popularity ?? 0) >= MIN_POPULARITY
          ? { name: top.name, department: top.known_for_department ?? "" }
          : null;
      return { hit };
    }
  );
  return value.hit;
}

/**
 * Finds actor/director names in a free-text query with at most two TMDB
 * person searches (cached for a week per candidate), so the default
 * no-LLM parameter extraction can still apply the ACTOR/DIRECTOR locks.
 */
export async function detectPeopleInQuery(
  query: string
): Promise<DetectedPeople> {
  const result: DetectedPeople = { actors: [], directors: [] };
  const candidates = personCandidates(query);
  if (candidates.length === 0 || !TMDB_API_KEY) return result;

  const lookups = await Promise.allSettled(
    candidates.slice(0, MAX_LOOKUPS).map(lookupCandidate)
  );

  const seen = new Set<string>();
  for (const lookup of lookups) {
    if (lookup.status !== "fulfilled" || !lookup.value) continue;
    const { name, department } = lookup.value;
    if (seen.has(name)) continue;
    seen.add(name);
    if (department === "Directing") result.directors.push(name);
    else result.actors.push(name);
  }

  if (result.actors.length + result.directors.length > 0) {
    log.debug({ query, ...result }, "Detected people in query");
  }
  return result;
}
