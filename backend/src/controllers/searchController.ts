import { Request, Response } from "express";
import * as cache from "../cache/index.js";
import { CacheKeys } from "../cache/index.js";
import {
  callGroqWithFallback,
  callGroqBrowserSearch,
  callGroqSimilar,
  extractKeywords,
  extractStructuredParams,
  callGroqRecommend,
} from "../services/aiService.js";
import {
  fetchEnrichedData,
  fetchFullDetailsById,
  getNativeTmdbRecommendations,
  enrichWithDeepData,
  searchTmdbDirect,
  searchTmdbDirectDetailed,
  fetchSuggestions,
  fetchWatchProviders,
  fetchRecommendPool,
  fetchTmdbRecommendationsById,
  resolveKeywordIds,
  type RecommendPoolOptions,
  splitTrailingYear,
  titleSimilarity,
} from "../services/tmdbService.js";
import {
  pickRelatedCandidates,
  rankAiMatches,
  type AiMatch,
  type RankingConstraints,
} from "../services/aiRanking.js";
import { getPerson } from "../services/personService.js";
import {
  indexMediaEmbeddings,
  semanticSearchByQuery,
} from "../services/embeddingService.js";
import { applyClickFeedbackPriors } from "../services/rankingService.js";
import {
  getNowPlayingMovieIds,
  markInTheaters,
} from "../services/theatricalService.js";
import { getLanguageCodes, getGenreIds } from "../utils/languageMap.js";
import {
  extractContentTokens,
  splitRefinementQuery,
} from "../utils/queryParser.js";
import {
  diversify,
  getNativeSimilarById,
  lexicalPreRank,
} from "../services/recommendService.js";
import { eraToDateRange } from "../utils/queryConstraints.js";
import { directSearchSchema } from "../middleware/validate.js";
import {
  MediaDetailsRequest,
  FindMoviesRequest,
  GetSimilarRequest,
  MediaExtrasRequest,
  AiSuggestion,
  BasicTmdbResult,
  StructuredParams,
  MoviesResponse,
  SimilarResponse,
  EnrichedMedia,
  MediaType,
  DirectSearchRequest,
  SearchSelectionRequest,
  PersonRole,
  PersonSummary,
  SuggestResponse,
} from "../types/index.js";
import { AI_SIMILAR_ENABLED, PROVIDERS } from "../config.js";
import { childLogger } from "../utils/logger.js";
import {
  recordSearch,
  recordSearchSelection,
  recordWatchEvent,
} from "../db/repositories.js";

const log = childLogger("search");

/** AI answers shorter than this are topped up with related titles. */
const AI_MIN_RESULTS = 6;
/** Pool items the recommend LLM gets to choose from. */
const RECOMMEND_SHORTLIST = 30;
const RECOMMEND_RESULTS = 12;

function dedupeMedia<T extends { id: number; media_type: string }>(
  items: T[]
): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.media_type}:${item.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const MOOD_TO_GENRES: Record<string, string[]> = {
  "dark-mysterious": ["Thriller", "Mystery", "Crime"],
  "feel-good": ["Comedy", "Family", "Romance"],
  "mind-bending": ["Sci-Fi", "Mystery", "Thriller"],
  heartwarming: ["Drama", "Family", "Romance"],
  "intense-thrilling": ["Action", "Thriller", "Crime"],
  nostalgic: ["Drama", "Romance"],
  adventurous: ["Adventure", "Action", "Fantasy"],
  romantic: ["Romance", "Drama"],
  "thought-provoking": ["Drama", "Sci-Fi", "Documentary"],
  "funny-lighthearted": ["Comedy", "Family"],
  "eerie-unsettling": ["Horror", "Thriller", "Mystery"],
  epic: ["Adventure", "Action", "War"],
};

function mergeMoodGenres(
  genres: string[],
  moods: string[] | undefined
): string[] {
  const output = [...genres];
  for (const mood of moods || []) {
    const mapped = MOOD_TO_GENRES[mood] || [];
    for (const genre of mapped) {
      if (!output.includes(genre)) output.push(genre);
    }
  }
  return output;
}

/**
 * Adds the now-playing flag at read time rather than storing it, so a cached
 * detail payload never carries a stale "in theatres" badge longer than the
 * now-playing list itself.
 */
async function withTheatricalStatus(
  item: EnrichedMedia
): Promise<EnrichedMedia> {
  if (item.media_type !== "movie") return item;
  const nowPlaying = await getNowPlayingMovieIds();
  return markInTheaters([item], nowPlaying)[0];
}

/**
 * `GET /api/media/:mediaType/:id` — full record for a single title.
 *
 * A GET rather than a reuse of `POST /api/media-details` because this is a
 * pure read of an immutable-ish resource, and every caching layer between the
 * browser and here — the CDN, Next.js's data cache, the browser itself — only
 * caches GETs. The Next.js detail route is server-rendered and revalidated on
 * a timer, so it needs a request that is legitimately cacheable.
 *
 * Responds 404 when TMDB has no such id, so the page can render `notFound()`
 * instead of an empty shell.
 */
export const getMediaById = async (
  req: Request,
  res: Response
): Promise<void> => {
  const { mediaType, id } = req.params;

  if (mediaType !== "movie" && mediaType !== "tv") {
    res.status(400).json({ error: "mediaType must be 'movie' or 'tv'" });
    return;
  }

  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    res.status(400).json({ error: "id must be a positive integer" });
    return;
  }

  const cacheKey = CacheKeys.details(mediaType, numericId);
  const cached = await cache.get<EnrichedMedia>(cacheKey);
  if (cached) {
    res.json(await withTheatricalStatus(cached));
    return;
  }

  try {
    const data = await fetchFullDetailsById(numericId, mediaType);

    if (!data) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    await cache.set(cacheKey, data, 3600);

    // A detail fetch is the strongest passive signal of interest the app
    // has — stronger than a search, weaker than a watchlist add — and it is
    // what Phase 5's taste profiles are built from. Fire-and-forget, and a
    // no-op when either the database or the user is absent.
    if (req.user?.userId) {
      void recordWatchEvent({
        userId: req.user.userId,
        tmdbId: data.id,
        mediaType: data.media_type,
        title: data.title,
        genres: data.genres ?? [],
        action: "viewed",
      });
    }

    res.json(await withTheatricalStatus(data));
  } catch (e) {
    log.error({ err: String(e) }, "[Media] Detail fetch error:");
    res.status(500).json({ error: "Failed to fetch details" });
  }
};

export const getMediaDetails = async (
  req: Request,
  res: Response
): Promise<void> => {
  const { id, title, year, media_type } = req.body as MediaDetailsRequest;

  // Check cache for details to save API calls
  const cacheKey = id
    ? CacheKeys.details(media_type, id)
    : CacheKeys.detailsByTitle(title ?? "", year, media_type);
  const cached = await cache.get(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  try {
    let data;

    if (id) {
      // Returns the complete record rather than just genres/director/cast.
      // The Next.js detail route renders from an id alone and has no prior
      // state to merge the extras into; the modal this endpoint was built for
      // did. Callers that already hold a title are unaffected — they just
      // receive fields they were going to overwrite anyway.
      data = await fetchFullDetailsById(id, media_type);
    } else if (title) {
      data = await fetchEnrichedData(title, year, media_type);
    }

    if (data) {
      await cache.set(cacheKey, data, 3600); // Cache details for 1 hour
      res.json(data);
    } else {
      res.json({}); // Return empty if not found to stop spinner
    }
  } catch (e) {
    log.error({ err: String(e) }, "Detail Fetch Error:");
    res.status(500).json({ error: "Failed to fetch details" });
  }
};

/**
 * Heuristically decides whether a query looks like a bare title (e.g. "Inception",
 * "3 Idiots") rather than a plot description. Title-like queries skip the AI
 * pipeline entirely and go straight to a direct TMDB search, since asking an LLM
 * to "identify" a query that's already the title is wasted latency and cost.
 *
 * Two signals disqualify a query from being title-like:
 *  1. It contains a plot/narrative word (see `plotKeywords`) — e.g. "man controlling a girl"
 *     is clearly a description, not a title.
 *  2. It's longer than 4 words — real movie/show titles are almost always short;
 *     anything longer is more likely a sentence describing the plot.
 */
/** Words that make a short query read like a plot, matched as whole words. */
const PLOT_WORD_PATTERN =
  /\b(?:about|story|where|who|man|woman|boy|girl|based on|set in|finds|journey|controlling|kills|loves|escapes|seeks|discovers)\b/i;

export function isLikelyTitleQuery(query: string): boolean {
  if (!query) return false;

  const q = query.toLowerCase().trim();
  if (PLOT_WORD_PATTERN.test(q)) return false;

  // Too long or has too many spaces → likely a description
  const words = q.split(/\s+/);
  if (words.length > 4) return false;

  // Looks like a clean title
  return true;
}

/** Queries this short are worth one TMDB lookup to check for a title. */
const TITLE_PROBE_MAX_WORDS = 5;
/** A probe hit this close to the query is treated as a title search. */
const TITLE_PROBE_MIN_SIMILARITY = 0.85;
/** Below this, a heuristic title match is noise for a 3+ word query. */
const TITLE_FAST_PATH_MIN_SIMILARITY = 0.6;

/** Best title similarity among the top few direct-search hits. */
function bestTitleSimilarity(
  query: string,
  results: BasicTmdbResult[]
): number {
  const cleaned = splitTrailingYear(
    query.replace(/\b(?:movies?|films?|shows?|series)\b/gi, " ")
  ).text;
  return results
    .slice(0, 3)
    .reduce(
      (best, item) => Math.max(best, titleSimilarity(cleaned, item.title)),
      0
    );
}
/**
 * Detects generic browsing-style queries that are too vague for AI
 * and would be better served by direct TMDB search.
 *
 * Examples that should match:
 *  - "akshay kumar movies"
 *  - "comedy movies"
 *  - "best horror films"
 *  - "top akshay kumar movies"
 *  - "shah rukh khan films"
 *  - "recent thriller movies"
 */
export function isGenericBrowsingQuery(query: string): boolean {
  if (!query) return false;
  const q = query.toLowerCase().trim();

  // Pattern 1: "<actor name> movies/films" or "movies by <actor>"
  // e.g. "akshay kumar movies", "shah rukh khan films"
  const genericSuffixPattern = /^(.+?)\s+(movies?|films?|shows?|series)$/i;
  const genericPrefixPattern =
    /^(best|top|latest|recent|new|popular|all)\s+(.+?)\s*(movies?|films?|shows?|series)?$/i;
  const moviesOfPattern =
    /^(movies?|films?|shows?|series)\s+(by|of|from|with)\s+/i;

  if (genericSuffixPattern.test(q)) {
    // Check that the prefix part doesn't contain plot words
    const match = q.match(genericSuffixPattern);
    const prefix = match![1];
    const plotWords = [
      "about",
      "where",
      "who",
      "story",
      "based on",
      "set in",
      "journey",
      "finds",
      "kills",
      "loves",
    ];
    if (!plotWords.some((pw) => new RegExp(`\\b${pw}\\b`).test(prefix))) {
      log.debug(
        `[Search] Detected generic browsing query (suffix pattern): "${q}"`
      );
      return true;
    }
  }

  if (genericPrefixPattern.test(q)) {
    const match = q.match(genericPrefixPattern);
    const middle = match![2];
    const plotWords = ["about", "where", "who", "story", "based on", "set in"];
    if (!plotWords.some((pw) => new RegExp(`\\b${pw}\\b`).test(middle))) {
      log.debug(
        `[Search] Detected generic browsing query (prefix pattern): "${q}"`
      );
      return true;
    }
  }

  if (moviesOfPattern.test(q)) {
    log.debug(
      `[Search] Detected generic browsing query (of/by pattern): "${q}"`
    );
    return true;
  }

  return false;
}

/**
 * Main search entry point (`POST /api/find-movies`).
 *
 * Routing order (fastest/cheapest path first, most expensive last):
 *   1. Cache lookup — identical description string, case/whitespace-insensitive.
 *   2. Fast path — bare title query (`isLikelyTitleQuery`) → direct TMDB search.
 *   3. Fast path — generic browsing query, e.g. "akshay kumar movies" (`isGenericBrowsingQuery`)
 *      → direct TMDB search. If TMDB comes back empty, falls through to the AI path
 *      rather than giving up (regex heuristics can misfire on ambiguous queries).
 *   4. AI path:
 *      a. `extractStructuredParams` — decompose the query into language/genre/actor/
 *         plot fields so the identification prompt can apply hard constraints.
 *         If the AI itself flags the query as generic (and our regexes missed it),
 *         short-circuit to direct TMDB search here too.
 *      b. `callGroqWithFallback` — ask the LLM to identify 1-3 real titles, grounded
 *         with TMDB/Wikipedia/DDG context (see `aiService.getStableContext`).
 *      c. If the AI returns nothing AND the query is short (<8 words), try one more
 *         direct TMDB search using AI-extracted keywords (`extractKeywords`) as a
 *         last-resort fallback — but only for short queries, since a long plot
 *         description turned into a keyword search tends to produce noise.
 *      d. Resolve each AI-suggested {title, year, media_type} against TMDB
 *         (`fetchEnrichedData`, which does the fuzzy-matching/robust search).
 *         If none of the AI's suggestions resolve to a real TMDB entry, fall back
 *         to a direct TMDB search with the extracted keywords.
 *
 * Successful responses are cached; TTL varies by which path produced the result
 * (1hr for direct-search fast paths, 5min for the short-query keyword fallback,
 * 24hr for a fully resolved AI result — the most expensive path to reproduce).
 */

export const directSearch = async (
  req: Request<{}, {}, DirectSearchRequest>,
  res: Response
): Promise<void> => {
  const { query } = directSearchSchema.parse(req.body);
  const cacheKey = CacheKeys.directSearch(query);

  const cached = await cache.get<MoviesResponse>(cacheKey);
  if (cached) {
    log.debug(`[Cache] Direct Search Hit: "${query.substring(0, 30)}"`);
    void recordSearch({
      userId: req.user?.userId || null,
      query,
      resultsCount: cached.movies.length,
      resolvedBy: "cache",
      durationMs: 0,
    });
    res.setHeader("X-Resolved-By", "cache");
    res.json(cached);
    return;
  }

  const startedAt = Date.now();
  const detailed = await searchTmdbDirectDetailed(query);
  let titles = detailed.results;
  const topPerson = detailed.people[0];

  // "christopher nolan" names a person, not a title: show their work rather
  // than the handful of titles that happen to share words with the name.
  if (topPerson && topPerson.similarity >= 0.9 && !detailed.hasTitleMatch) {
    try {
      const role = DEPARTMENT_ROLE[topPerson.department] ?? undefined;
      const person = await getPerson(topPerson.id, role);
      if (person && person.filmography.length > 0) {
        titles = [...person.filmography]
          .filter((entry) => entry.release_date)
          .sort((a, b) => b.popularity - a.popularity)
          .slice(0, 20);
      }
    } catch (error) {
      log.debug(
        { err: String(error) },
        "Person filmography fill failed; keeping title results"
      );
    }
  }

  const enriched = await enrichWithDeepData(titles, 10);
  const people: PersonSummary[] = detailed.people.map(
    ({ id, name, profile_path, department, known_for }) => ({
      id,
      name,
      profile_path,
      department,
      known_for,
    })
  );
  const response: MoviesResponse = { movies: enriched, people };

  // Avoid caching empty results so transient misses do not stick across retries.
  if (enriched.length > 0) {
    await cache.set(cacheKey, response, 3600);
  }

  void recordSearch({
    userId: req.user?.userId || null,
    query,
    resultsCount: enriched.length,
    resolvedBy: "title",
    durationMs: Date.now() - startedAt,
  });

  res.setHeader("X-Resolved-By", "title");
  res.json(response);
};

const DEPARTMENT_ROLE: Record<string, PersonRole> = {
  Directing: "directing",
  Acting: "acting",
  Writing: "writing",
  Production: "producing",
};

/** `GET /api/suggest?q=` — typeahead for the "Find a title" box. */
export const getSuggestions = async (
  _req: Request,
  res: Response
): Promise<void> => {
  const { q } = res.locals.query as { q: string };
  try {
    const { value } = await cache.remember<SuggestResponse>(
      CacheKeys.suggest(q),
      3600,
      async () => ({ suggestions: await fetchSuggestions(q) })
    );
    res.json(value);
  } catch (error) {
    log.debug({ err: String(error) }, "Suggestions failed");
    res.json({ suggestions: [] } satisfies SuggestResponse);
  }
};

export const submitSearchSelection = async (
  req: Request<{}, {}, SearchSelectionRequest>,
  res: Response
): Promise<void> => {
  const { query, selectedResultId } = req.body;

  if (!req.user?.userId) {
    // Anonymous traffic cannot be attached to a user profile. We still return
    // success so the client can fire-and-forget this event.
    res.status(202).json({ recorded: false });
    return;
  }

  await recordSearchSelection(req.user.userId, query, selectedResultId);
  res.status(204).end();
};

export const findMovies = async (
  req: Request,
  res: Response
): Promise<void> => {
  const { description, mode = "ai" } = req.body as FindMoviesRequest;
  if (!description) {
    res.status(400).json({ error: "Description required" });
    return;
  }

  const cacheKey = CacheKeys.search(mode, description);
  const startedAt = Date.now();

  /**
   * Single exit point for a successful search.
   *
   * `findMovies` has six of them across its routing ladder, and every one had
   * to cache, respond and — now — record. Centralising it keeps those three
   * from drifting apart, and makes `resolvedBy` cheap to attach: which branch
   * answered is the one thing the Phase 5 eval harness most needs and the
   * logs never recorded.
   */
  const respond = async (
    movies: EnrichedMedia[],
    resolvedBy:
      | "cache"
      | "title"
      | "generic"
      | "ai-generic"
      | "ai"
      | "recommend"
      | "semantic"
      | "keyword-fallback"
      | "none",
    ttlSeconds: number | null
  ): Promise<void> => {
    let rankedMovies = movies;
    try {
      rankedMovies = await applyClickFeedbackPriors(movies);
    } catch (error) {
      log.debug({ err: String(error) }, "Click-prior ranking skipped");
    }

    const response: MoviesResponse = { movies: rankedMovies };
    if (ttlSeconds !== null) await cache.set(cacheKey, response, ttlSeconds);

    // Not awaited: recording that a search happened must never be able to
    // delay or fail the search itself. The repository swallows its own errors.
    void recordSearch({
      userId: req.user?.userId || null,
      query: description,
      resultsCount: rankedMovies.length,
      resolvedBy,
      durationMs: Date.now() - startedAt,
    });

    if (rankedMovies.length > 0 && resolvedBy !== "cache") {
      void indexMediaEmbeddings(rankedMovies, resolvedBy).catch((error) => {
        log.debug(
          { err: String(error) },
          "Embedding index update failed for response payload"
        );
      });
    }

    res.setHeader("X-Resolved-By", resolvedBy);
    res.json(response);
  };

  const cached = await cache.get<MoviesResponse>(cacheKey);
  if (cached) {
    log.debug(`[Cache] Hit: "${description.substring(0, 20)}..."`);
    await respond(cached.movies, "cache", null);
    return;
  }

  try {
    log.debug(`[Search] Processing: "${description.substring(0, 50)}..."`);

    let aiResults: AiSuggestion[] = [];
    const { baseQuery, refinements } = splitRefinementQuery(description);
    const isGeneric =
      refinements.length === 0 && isGenericBrowsingQuery(description);
    const wordCount = baseQuery.split(/\s+/).filter(Boolean).length;
    let isTitle = refinements.length === 0 && isLikelyTitleQuery(description);
    let titleResults: BasicTmdbResult[] | null = null;

    // Title probe: "Iron Man", "Gone Girl" or "Who Am I" contain plot words
    // but are titles. One cheap TMDB lookup settles it before an LLM call.
    if (
      mode !== "recommend" &&
      refinements.length === 0 &&
      !isTitle &&
      !isGeneric &&
      wordCount <= TITLE_PROBE_MAX_WORDS
    ) {
      try {
        titleResults = await searchTmdbDirect(description);
        if (
          bestTitleSimilarity(description, titleResults) >=
          TITLE_PROBE_MIN_SIMILARITY
        ) {
          log.debug(`[Search] Title probe matched "${description}".`);
          isTitle = true;
        }
      } catch (error) {
        log.debug({ err: String(error) }, "[Search] Title probe failed");
      }
    }

    const trySemanticFallback = async (
      query: string,
      preferredType?: MediaType,
      expectedLanguages?: string[]
    ): Promise<boolean> => {
      const semantic = await semanticSearchByQuery(query, {
        mediaType: preferredType,
        languages: expectedLanguages,
        limit: 10,
        minSimilarity: 0.62,
      });

      if (semantic.length === 0) return false;

      const enriched = await enrichWithDeepData(semantic);
      if (enriched.length === 0) return false;

      await respond(enriched, "semantic", 1800);
      return true;
    };

    // ─── Recommend Mode ─────────────────────────────────────────
    if (mode === "recommend") {
      log.debug("[Search] Recommend mode requested. Skipping fast paths.");

      let structuredParams: StructuredParams | null = null;
      try {
        structuredParams = await extractStructuredParams(description);
      } catch (e: unknown) {
        const err = e as { status?: number };
        if (err.status === 429) {
          res.status(429).json({
            error: "AI service rate limit exceeded. Please try again later.",
            status: 429,
          });
          return;
        }
        log.warn(
          "[Search] Structured param extraction failed in recommend mode."
        );
      }

      if (structuredParams) {
        const eraRange = eraToDateRange(structuredParams.era);
        const languageCodes = getLanguageCodes(structuredParams.language);
        const moodAwareGenres = mergeMoodGenres(
          structuredParams.genres,
          structuredParams.mood_tags
        );
        const excludeGenreIds = getGenreIds(
          structuredParams.exclude_genres ?? []
        );
        const genreIds = getGenreIds(moodAwareGenres).filter(
          (id) => !excludeGenreIds.includes(id)
        );
        const providerIds = (structuredParams.providers ?? [])
          .map((key) => PROVIDERS[key as keyof typeof PROVIDERS])
          .filter((id): id is number => typeof id === "number");

        const baseOptions: RecommendPoolOptions = {
          mediaType: structuredParams.media_types[0] || "movie",
          languageCode: languageCodes[0] || "",
          genreIds,
          excludeGenreIds,
          dateGte: eraRange?.gte,
          dateLte: eraRange?.lte,
          maxRuntime: structuredParams.max_runtime ?? null,
          providerIds,
        };

        // Plot words become TMDB keywords for a second, more specific pool
        // that is merged in front of the general one.
        const keywordTerms = structuredParams.plot_keywords
          ? extractContentTokens(structuredParams.plot_keywords, 3)
          : [];
        const keywordIds =
          keywordTerms.length > 0
            ? (await resolveKeywordIds(keywordTerms)).slice(0, 4)
            : [];

        const [keywordPool, generalPool] = await Promise.all([
          keywordIds.length > 0
            ? fetchRecommendPool({ ...baseOptions, keywordIds, pages: 1 })
            : Promise.resolve([]),
          fetchRecommendPool(baseOptions),
        ]);
        let discoverResults = dedupeMedia([...keywordPool, ...generalPool]);

        // A narrow genre/language/era combination (common for mood-driven
        // queries, which often stack 3-5 mapped genre ids) can legitimately
        // return zero TMDB results. Retry once with just the primary genre
        // before giving up on a pool entirely — better than falling through
        // to the identify-a-specific-title ladder below, which cannot answer
        // a vibe query ("epic adventure with grand scale") that names no real
        // plot to verify against.
        if (discoverResults.length === 0 && genreIds.length > 1) {
          discoverResults = await fetchRecommendPool({
            ...baseOptions,
            genreIds: [genreIds[0]],
            providerIds: [],
          });
        }

        if (discoverResults.length > 0) {
          log.debug(
            `[Search] Fetched ${discoverResults.length} candidates from TMDB discover.`
          );

          const preRanked = lexicalPreRank(
            baseQuery,
            discoverResults,
            moodAwareGenres
          );
          const shortlist = preRanked.slice(0, RECOMMEND_SHORTLIST);
          const reasons = new Map<number, string>();
          let ordered: BasicTmdbResult[] = preRanked;

          try {
            const picks = await callGroqRecommend(description, shortlist);
            if (picks.length > 0) {
              log.debug(
                `[Search] AI ranked ${picks.length} titles from candidate pool.`
              );
              const chosen = picks.map(({ index, reason }) => {
                const item = shortlist[index];
                if (reason) reasons.set(item.id, reason);
                return item;
              });
              const chosenIds = new Set(chosen.map((item) => item.id));
              ordered = [
                ...chosen,
                ...preRanked.filter((item) => !chosenIds.has(item.id)),
              ];
            }
          } catch (e) {
            // The pool is real and already filtered, so the pre-ranked pool
            // is still a good answer when ranking fails. Falling through to
            // the identify-a-title ladder (as this once did) produced "No
            // Matches Found" for mood queries that name no specific title.
            log.warn(
              { err: String(e) },
              "[Search] AI ranking of candidate pool failed; using pre-ranked pool."
            );
          }

          const final = diversify(ordered, RECOMMEND_RESULTS);
          const enriched = await enrichWithDeepData(final, RECOMMEND_RESULTS);
          const foundMovies = enriched.map((item) =>
            reasons.has(item.id)
              ? { ...item, match_reason: reasons.get(item.id) }
              : item
          );

          if (foundMovies.length > 0) {
            await respond(foundMovies, "recommend", 86400);
            return;
          }
        }
      }
      log.debug(
        "[Search] Recommend mode yielded nothing from TMDB discover. Falling back to AI ladder."
      );
    }

    // ─── Fast Path: Direct title lookup ─────────────────────────
    if (mode !== "recommend" && isTitle) {
      log.debug("[Search] Detected title query. Skipping AI Search.");

      const directResults =
        titleResults ?? (await searchTmdbDirect(description));
      // Quality gate: a 3+ word query whose best hit is a weak title match is
      // probably a description after all.
      const weak =
        wordCount >= 3 &&
        bestTitleSimilarity(description, directResults) <
          TITLE_FAST_PATH_MIN_SIMILARITY;

      if (directResults.length > 0 && !weak) {
        const enriched = await enrichWithDeepData(directResults);
        await respond(enriched, "title", 3600);
        return;
      }
    }

    // ─── Fast Path: Generic browsing query ──────────────────────
    if (mode !== "recommend" && isGeneric) {
      log.debug(
        "[Search] Detected generic browsing query. Skipping AI, using TMDB direct search."
      );

      const directResults = await searchTmdbDirect(description);

      if (directResults.length > 0) {
        const enriched = await enrichWithDeepData(directResults);
        await respond(enriched, "generic", 3600);
        return;
      }
      // If direct search fails for generic query, fall through to AI
    }

    // ─── AI Path: Extract structured params first ───────────────
    let structuredParams: StructuredParams | null = null;
    try {
      structuredParams = await extractStructuredParams(description);

      // Double-check: if AI says it's generic but our regex missed it
      if (
        mode !== "recommend" &&
        structuredParams?.is_generic &&
        !structuredParams.plot_keywords
      ) {
        log.debug(
          "[Search] AI flagged query as generic. Using TMDB direct search."
        );
        const directResults = await searchTmdbDirect(description);
        if (directResults.length > 0) {
          const enriched = await enrichWithDeepData(directResults);
          await respond(enriched, "ai-generic", 3600);
          return;
        }
      }
    } catch (e: unknown) {
      const err = e as { status?: number };
      if (err.status === 429) {
        res.status(429).json({
          error: "AI service rate limit exceeded. Please try again later.",
          status: 429,
        });
        return;
      }
      log.warn(
        "[Search] Structured param extraction failed, continuing with basic AI search."
      );
    }

    // ─── AI Search with structured context ──────────────────────
    let aiKeywords: string = description;
    try {
      const aiData: AiSuggestion[] | any = await callGroqWithFallback(
        description,
        structuredParams
      );
      // Handle both old {results, keywords} and new [results] formats
      if (Array.isArray(aiData)) {
        aiResults = aiData;
        aiKeywords = description;
      } else {
        aiResults = aiData.results || [];
        aiKeywords = aiData.keywords || description;
      }
    } catch (e: unknown) {
      const err = e as { status?: number; message?: string };
      if (err.status === 429) {
        res.status(429).json({
          error: "AI service rate limit exceeded. Please try again later.",
          status: 429,
        });
        return;
      }
      log.warn("[Search] AI Service Failed. Switching to Fallback.");
    }

    const expectedLanguages = getLanguageCodes(structuredParams?.language);
    const userWantsTV =
      /show|series|season/i.test(baseQuery) ||
      (structuredParams?.media_types?.length === 1 &&
        structuredParams.media_types[0] === "tv");
    const userWantsMovie =
      /\b(movie|film)\b/i.test(baseQuery) ||
      (structuredParams?.media_types?.length === 1 &&
        structuredParams.media_types[0] === "movie");
    const strictMediaType = userWantsTV !== userWantsMovie;

    const rankingConstraints: RankingConstraints = {
      params: structuredParams,
      languages: expectedLanguages,
    };

    const resolveAiSuggestions = async (
      suggestions: AiSuggestion[]
    ): Promise<EnrichedMedia[]> => {
      const results = await Promise.all(
        suggestions.map((item) => {
          let effectiveType = item.media_type || "movie";
          if (userWantsTV && !userWantsMovie) effectiveType = "tv";

          log.debug(
            `[Search] Fetching: "${item.title}" (${item.year}) [${effectiveType}]`
          );
          return fetchEnrichedData(
            item.title,
            item.year?.toString() || "",
            effectiveType,
            expectedLanguages,
            strictMediaType
          );
        })
      );
      const matches: AiMatch[] = [];
      results.forEach((item, index) => {
        if (item) matches.push({ item, suggestion: suggestions[index] });
      });
      return rankAiMatches(baseQuery, matches, rankingConstraints);
    };

    /**
     * "You may also mean": tops a short AI answer up to six titles from the
     * best match's TMDB recommendations. No extra LLM call.
     */
    const withRelatedFill = async (
      movies: EnrichedMedia[]
    ): Promise<EnrichedMedia[]> => {
      const need = AI_MIN_RESULTS - movies.length;
      if (mode !== "ai" || movies.length === 0 || need <= 0) return movies;
      try {
        const top = movies[0];
        const candidates = await fetchTmdbRecommendationsById(
          top.id,
          top.media_type
        );
        const picks = pickRelatedCandidates(
          candidates,
          movies,
          rankingConstraints,
          need
        );
        if (picks.length === 0) return movies;
        const related = await enrichWithDeepData(picks, picks.length);
        return [
          ...movies,
          ...related.map((item) => ({
            ...item,
            match_kind: "related" as const,
          })),
        ];
      } catch (error) {
        log.debug({ err: String(error) }, "[Search] Related fill skipped");
        return movies;
      }
    };

    const isShortQuery = baseQuery.split(/\s+/).filter(Boolean).length < 8;

    // 3. Normal AI Flow — resolve AI suggestions against TMDB
    log.debug({ payload: JSON.stringify(aiResults) }, `[Search] AI Results:`);
    let foundMovies =
      aiResults && aiResults.length > 0
        ? await resolveAiSuggestions(aiResults)
        : [];

    // 3b. Web-grounded Groq browser_search recovery when the initial pass
    // returned nothing or all guesses failed TMDB/language verification.
    const rejectedTitles = (aiResults || [])
      .map((item) => item.title)
      .filter(Boolean);

    if (foundMovies.length === 0) {
      try {
        const browserSuggestions = await callGroqBrowserSearch(
          description,
          structuredParams,
          rejectedTitles
        );
        if (browserSuggestions.length > 0) {
          log.debug(
            { payload: JSON.stringify(browserSuggestions) },
            "[Search] AI BrowserSearch Results:"
          );
          foundMovies = await resolveAiSuggestions(browserSuggestions);
        }
      } catch (browserErr) {
        log.warn(
          { err: String(browserErr) },
          "[Search] BrowserSearch fallback failed."
        );
      }
    }

    // 3c. If initial guesses failed verification and browser_search didn't
    // recover, try one exclusion-guided structured retry.
    if (foundMovies.length === 0 && rejectedTitles.length > 0) {
      try {
        log.debug(
          { rejectedTitles },
          "[Search] AI suggestions failed TMDB/language verification. Retrying once with exclusions."
        );
        const retrySuggestions = await callGroqWithFallback(
          description,
          structuredParams,
          rejectedTitles
        );
        if (retrySuggestions.length > 0) {
          foundMovies = await resolveAiSuggestions(retrySuggestions);
        }
      } catch (retryError) {
        log.warn(
          { err: String(retryError) },
          "[Search] Exclusion retry failed."
        );
      }
    }

    if (foundMovies.length > 0) {
      foundMovies = await withRelatedFill(foundMovies);
      await respond(foundMovies, "ai", 86400);
      return;
    }

    // 4. Short-query keyword fallback & pgvector semantic fallback
    if (isShortQuery) {
      if (aiKeywords === description) {
        aiKeywords = await extractKeywords(baseQuery);
      }
      log.debug(
        `[Search] AI yielded no verified matches. Trying Direct Search with: "${aiKeywords}"`
      );
      const directResults = await searchTmdbDirect(aiKeywords);
      if (directResults.length > 0) {
        const enriched = await enrichWithDeepData(directResults);
        await respond(enriched, "keyword-fallback", 300);
        return;
      }
    }

    const semanticResolved = await trySemanticFallback(
      aiKeywords || baseQuery,
      userWantsTV && !userWantsMovie ? "tv" : "movie",
      expectedLanguages
    );
    if (semanticResolved) return;

    // Not cached: an empty result is usually a retrieval failure rather
    // than a fact about the catalogue, and caching it would pin that
    // failure in place for everyone who asks the same thing.
    await respond([], "none", null);
    return;
  } catch (error) {
    log.error({ err: String(error) }, "[Search Controller]");
    res.status(500).json({ error: "Server error" });
  }
};

/**
 * `POST /api/get-similar` — "Find Similar" for a specific title.
 *
 * 1. Ask the LLM for 5 similar titles, grounded with the source title's own
 *    genres/plot/cast/director (`callGroqSimilar`), then resolve each suggestion
 *    against TMDB (`fetchEnrichedData`).
 * 2. If the AI call fails or every suggestion fails to resolve, fall back to
 *    TMDB's native `/similar` endpoint (`getNativeTmdbRecommendations`) — lower
 *    quality (no thematic reasoning, just TMDB's own similarity graph) but always
 *    available and doesn't depend on the LLM being up.
 */
export const getSimilar = async (
  req: Request,
  res: Response
): Promise<void> => {
  const {
    id,
    title,
    media_type,
    year,
    genres,
    overview,
    cast,
    director,
    original_language,
  } = req.body as GetSimilarRequest;
  if (!title || !media_type) {
    res.status(400).json({ error: "Title/Type required" });
    return;
  }

  try {
    const cacheKey = id
      ? CacheKeys.similarById(media_type, id)
      : CacheKeys.similar(media_type, title, year);
    const cached = await cache.get<SimilarResponse>(cacheKey);
    if (cached) {
      res.setHeader("X-Cache", "HIT");
      res.json(cached);
      return;
    }

    let finalResults: EnrichedMedia[] = [];

    // 0. With an id, TMDB's own graph (recommendations + similar +
    //    collection, re-scored) answers without an LLM call or title search.
    if (id) {
      const native = await getNativeSimilarById({
        id,
        media_type,
        genres: genres ?? [],
        original_language: original_language ?? "",
      });
      if (native.length > 0) {
        finalResults = await enrichWithDeepData(native, native.length);
      }
    }

    // 1. Try AI with enriched context when enabled
    if (finalResults.length === 0 && AI_SIMILAR_ENABLED) {
      try {
        const enrichedData = { genres, overview, cast, director };
        const recommendations = await callGroqSimilar(
          title,
          media_type,
          year,
          enrichedData
        );
        if (recommendations && recommendations.length > 0) {
          const enriched = await Promise.all(
            recommendations.map((item) =>
              fetchEnrichedData(
                item.title,
                item.year?.toString() || "",
                item.media_type || media_type
              )
            )
          );
          finalResults = enriched.filter(Boolean) as EnrichedMedia[];
        }
      } catch (e: unknown) {
        const err = e as { status?: number; message?: string };
        if (err.status === 429) {
          log.warn(
            { title, media_type },
            "[Similar] AI rate-limited (429); falling back to native TMDB."
          );
        } else {
          log.warn("[Similar] AI Service Failed. Falling back to native.");
        }
      }
    }

    // 2. Fallback to Native TMDB if AI failed or returned nothing
    if (finalResults.length === 0) {
      log.debug(`[Similar] Fallback to Native for: ${title} (${media_type})`);
      const nativeRecs = await getNativeTmdbRecommendations(
        title,
        year || "",
        media_type
      );
      if (nativeRecs.length > 0) {
        finalResults = await enrichWithDeepData(nativeRecs, 10);
      }
    }

    if (finalResults.length > 0) {
      try {
        finalResults = await applyClickFeedbackPriors(finalResults);
      } catch (error) {
        log.debug({ err: String(error) }, "Click-prior ranking skipped");
      }

      await cache.set(cacheKey, { similar: finalResults }, 86_400);

      void indexMediaEmbeddings(finalResults, "similar").catch((error) => {
        log.debug(
          { err: String(error) },
          "Embedding index update failed for similar results"
        );
      });
    }

    res.setHeader("X-Cache", "MISS");
    res.json({ similar: finalResults });
  } catch (e) {
    log.error(e);
    res.status(500).json({ error: "Error" });
  }
};

export const getMediaExtras = async (
  req: Request,
  res: Response
): Promise<void> => {
  const { id, media_type, title } = req.body as MediaExtrasRequest & {
    title?: string;
  };
  if (!id || !media_type) {
    res.json({});
    return;
  }

  try {
    const providers = await fetchWatchProviders(id, media_type, title);
    res.json({ providers });
  } catch {
    res.json({ providers: [] });
  }
};
