import {
  GROUNDING_SOURCE_TIMEOUT_MS,
  GROUNDING_TOTAL_TIMEOUT_MS,
  GROUNDING_SOURCES,
  GROQ_BROWSER_SEARCH_ENABLED,
  GROQ_BROWSER_SEARCH_MODEL,
  LLM_EXTRACT_KEYWORDS,
  LLM_EXTRACT_PARAMS,
  TAVILY_API_KEY,
  TAVILY_TIMEOUT_MS,
  TMDB_API_KEY,
} from "../config.js";
import { fetchWithTimeout, bestEffort } from "../utils/http.js";
import {
  GENRE_ID_MAP,
  LANGUAGE_GROUPS,
  LANGUAGE_MAP,
  getLanguageCodes,
  getGenreIds,
} from "../utils/languageMap.js";
import {
  splitRefinementQuery,
  extractContentTokens,
} from "../utils/queryParser.js";
import type {
  ChatMessage,
  StructuredParams,
  AiSuggestion,
  MediaType,
  MoodTag,
  WikiSearchResponse,
  TmdbPaginatedResponse,
} from "../types/index.js";
import { childLogger } from "../utils/logger.js";
import { recordEvalGroundingSource } from "../eval/telemetry.js";
import { groqChat } from "./llm/groq.js";
import { detectPeopleInQuery, type DetectedPeople } from "./peopleDetection.js";
import { parseQueryConstraints } from "../utils/queryConstraints.js";
import {
  isEmbeddingsConfigured,
  semanticSearchByQuery,
} from "./embeddingService.js";
import { isDatabaseEnabled } from "../db/index.js";
import { z } from "zod";

const log = childLogger("ai");

function sourceEnabled(name: string): boolean {
  return GROUNDING_SOURCES.has(name);
}

// ─── Structured Parameter Extraction ────────────────────────────────────────

const MOOD_PATTERNS: Array<{ tag: MoodTag; pattern: RegExp }> = [
  {
    tag: "dark-mysterious",
    pattern: /\b(dark|mysterious|noir|gritty|bleak)\b/i,
  },
  {
    tag: "feel-good",
    pattern: /\b(feel[- ]?good|uplifting|cheerful|cozy|relax)\b/i,
  },
  {
    tag: "mind-bending",
    pattern: /\b(mind[- ]?bending|twist|psychological|surreal|trippy)\b/i,
  },
  {
    tag: "heartwarming",
    pattern: /\b(heartwarming|touching|wholesome|emotional)\b/i,
  },
  {
    tag: "intense-thrilling",
    pattern: /\b(intense|gripping|edge of seat|suspenseful|thriller)\b/i,
  },
  { tag: "nostalgic", pattern: /\b(nostalgic|classic|childhood|retro)\b/i },
  {
    tag: "adventurous",
    pattern: /\b(adventure|adventurous|journey|quest|expedition)\b/i,
  },
  { tag: "romantic", pattern: /\b(romantic|romance|love story)\b/i },
  {
    tag: "thought-provoking",
    pattern: /\b(thought[- ]?provoking|philosophical|deep)\b/i,
  },
  {
    tag: "funny-lighthearted",
    pattern: /\b(funny|hilarious|lighthearted|laugh|comedy)\b/i,
  },
  {
    tag: "eerie-unsettling",
    pattern: /\b(eerie|unsettling|creepy|haunting|spooky)\b/i,
  },
  { tag: "epic", pattern: /\b(epic|grand scale|saga)\b/i },
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Deterministic local parameter parser used by default so AI searches don't
 * burn an extra LLM call before the identification/recommendation pass.
 */
export function extractStructuredParamsLocal(query: string): StructuredParams {
  const { baseQuery, refinements } = splitRefinementQuery(query);
  const fullText = `${baseQuery} ${refinements.join(" ")}`.trim();
  const constraints = parseQueryConstraints(fullText);
  // Exclusions, runtimes, platforms and year ranges are consumed first so
  // "not horror" does not also read as a horror request.
  const lower = constraints.remaining;

  let language: string | null = null;
  let stripped = lower;

  const groupKeys = Object.keys(LANGUAGE_GROUPS)
    .filter((k) => k !== "south")
    .sort((a, b) => b.length - a.length);
  for (const key of groupKeys) {
    const re = new RegExp(`\\b${escapeRegex(key)}\\b`, "i");
    if (re.test(stripped)) {
      language = key;
      stripped = stripped.replace(re, " ");
      break;
    }
  }

  if (!language) {
    const langKeys = Object.keys(LANGUAGE_MAP).sort(
      (a, b) => b.length - a.length
    );
    for (const key of langKeys) {
      const re = new RegExp(`\\b${escapeRegex(key)}\\b`, "i");
      if (re.test(stripped)) {
        language = key;
        stripped = stripped.replace(re, " ");
        break;
      }
    }
  }

  const genres: string[] = [];
  const genreKeys = Object.keys(GENRE_ID_MAP).sort(
    (a, b) => b.length - a.length
  );
  for (const key of genreKeys) {
    const re = new RegExp(`\\b${escapeRegex(key)}\\b`, "i");
    if (re.test(stripped)) {
      genres.push(key);
      stripped = stripped.replace(
        new RegExp(`\\b${escapeRegex(key)}\\b`, "gi"),
        " "
      );
    }
  }

  const wantsMovie = /\b(movie|movies|film|films)\b/i.test(lower);
  const wantsTv = /\b(tv|show|shows|series|season|seasons|sitcom)\b/i.test(
    lower
  );
  const media_types: MediaType[] =
    wantsMovie && !wantsTv
      ? ["movie"]
      : wantsTv && !wantsMovie
        ? ["tv"]
        : ["movie", "tv"];

  let era: string | null = constraints.yearRange;
  const fullDecade = /\b((?:19|20)\d0)s?\b/i.exec(lower);
  if (era) {
    // A year range already claimed the years in the query.
  } else if (fullDecade) {
    era = `${fullDecade[1]}s`;
    stripped = stripped.replace(fullDecade[0], " ");
  } else {
    const shortDecade = /\b([3-9]0)s\b/i.exec(lower);
    if (shortDecade) {
      era = `19${shortDecade[1]}s`;
      stripped = stripped.replace(shortDecade[0], " ");
    } else {
      const exactYear = /\b(19\d{2}|20\d{2})\b/.exec(lower);
      if (exactYear) {
        era = exactYear[1];
        stripped = stripped.replace(exactYear[0], " ");
      }
    }
  }

  const mood_tags: MoodTag[] = MOOD_PATTERNS.filter((m) =>
    m.pattern.test(lower)
  ).map((m) => m.tag);

  const remainingTokens = extractContentTokens(stripped, 6);
  const plot_keywords =
    remainingTokens.length > 0 ? remainingTokens.join(" ") : null;
  const is_generic =
    plot_keywords === null &&
    (Boolean(language) || genres.length > 0 || Boolean(era));

  return {
    language,
    genres: genres.filter((g) => !constraints.exclude_genres.includes(g)),
    actors: [],
    directors: [],
    plot_keywords,
    mood_tags,
    media_types,
    era,
    is_generic,
    exclude_genres: constraints.exclude_genres,
    max_runtime: constraints.max_runtime,
    providers: constraints.providers,
  };
}

/**
 * Decomposes a user's natural-language description into structured fields
 * so downstream search can apply hard constraints (language, actor, genre, etc.)
 */
export async function extractStructuredParams(
  query: string
): Promise<StructuredParams> {
  if (!LLM_EXTRACT_PARAMS) {
    const local = extractStructuredParamsLocal(query);
    return withDetectedPeople(local, splitRefinementQuery(query).baseQuery);
  }

  const prompt = `You are a movie/TV query parser. Extract structured parameters from the user's description.

Rules:
1. "language" — detect any language or regional film industry mentioned (e.g. "marathi", "hindi", "bollywood", "korean"). Use null if not mentioned.
2. "genres" — array of genre keywords (e.g. ["comedy", "action", "spy", "romance"]). Use [] if none.
3. "actors" — array of actor names mentioned. Use [] if none.
4. "directors" — array of director names mentioned. Use [] if none.
5. "plot_keywords" — concise plot description stripped of actor/language/genre info. Use null if the query is just an actor/genre listing.
6. "mood_tags" — array from this list only: ["dark-mysterious","feel-good","mind-bending","heartwarming","intense-thrilling","nostalgic","adventurous","romantic","thought-provoking","funny-lighthearted","eerie-unsettling","epic"]. Use [] if no mood is implied.
7. "media_types" — ["movie"] if user says movie/film, ["tv"] if user says show/series/season, ["movie", "tv"] if unspecified.
8. "era" — decade or year range if mentioned (e.g. "90s", "2020s"). Use null if not mentioned.
9. "is_generic" — true if the query is just an actor name, genre, or simple browsing query with NO specific plot. false otherwise.

Output a valid JSON object ONLY. No markdown, no commentary.

Query: "${query}"`;

  try {
    const content = await groqChat([{ role: "user", content: prompt }], {
      temperature: 0.05,
      maxTokens: 1024,
      responseFormat: {
        type: "json_schema",
        json_schema: {
          name: "structured_params",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              language: { type: ["string", "null"] },
              genres: { type: "array", items: { type: "string" } },
              actors: { type: "array", items: { type: "string" } },
              directors: { type: "array", items: { type: "string" } },
              plot_keywords: { type: ["string", "null"] },
              mood_tags: {
                type: "array",
                items: {
                  type: "string",
                  enum: [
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
                  ],
                },
              },
              media_types: {
                type: "array",
                items: { type: "string", enum: ["movie", "tv"] },
              },
              era: { type: ["string", "null"] },
              is_generic: { type: "boolean" },
            },
            required: [
              "language",
              "genres",
              "actors",
              "directors",
              "plot_keywords",
              "mood_tags",
              "media_types",
              "era",
              "is_generic",
            ],
          },
        },
      },
      label: "extractStructuredParams",
    });

    const parsed = parseJsonObjectSafe(content, "extractStructuredParams");
    const result = structuredParamsSchema.parse(parsed);
    log.debug({ payload: JSON.stringify(result) }, `[AI] Structured Params:`);
    // The model is not asked for these; the deterministic parser covers them.
    const extra = parseQueryConstraints(query);
    return {
      exclude_genres: extra.exclude_genres,
      max_runtime: extra.max_runtime,
      providers: extra.providers,
      language: result.language ?? null,
      genres: result.genres.filter(
        (g) => !extra.exclude_genres.includes(g.toLowerCase())
      ),
      actors: result.actors,
      directors: result.directors,
      plot_keywords: result.plot_keywords ?? null,
      mood_tags: result.mood_tags as MoodTag[],
      media_types: result.media_types as MediaType[],
      era: result.era ?? extra.yearRange ?? null,
      is_generic: result.is_generic,
    };
  } catch (e: any) {
    if ((e as { status?: number })?.status === 429) {
      throw e;
    }
    log.warn(
      { err: String(e.message) },
      "[AI] Structured param extraction failed:"
    );
    return getDefaultParams();
  }
}

/**
 * Adds actors/directors found by TMDB person search to locally parsed
 * params, and drops their names from the plot keywords so a query like
 * "akshay kumar comedy" is treated as a browse, not a plot.
 */
async function withDetectedPeople(
  params: StructuredParams,
  baseQuery: string
): Promise<StructuredParams> {
  let detected: DetectedPeople;
  try {
    detected = await detectPeopleInQuery(baseQuery);
  } catch (error) {
    log.debug({ err: String(error) }, "[AI] People detection skipped");
    return params;
  }
  if (detected.actors.length === 0 && detected.directors.length === 0) {
    return params;
  }

  const nameTokens = new Set(
    [...detected.actors, ...detected.directors].flatMap((name) =>
      name.toLowerCase().split(/\s+/)
    )
  );
  const plotTokens = (params.plot_keywords ?? "")
    .split(/\s+/)
    .filter((token) => token && !nameTokens.has(token));
  const plot_keywords = plotTokens.length > 0 ? plotTokens.join(" ") : null;

  return {
    ...params,
    actors: detected.actors,
    directors: detected.directors,
    plot_keywords,
    is_generic: plot_keywords === null,
  };
}

function getDefaultParams(): StructuredParams {
  return {
    language: null,
    genres: [],
    actors: [],
    directors: [],
    plot_keywords: null,
    mood_tags: [],
    media_types: ["movie", "tv"],
    era: null,
    is_generic: false,
  };
}

class LlmResponseValidationError extends Error {
  constructor(
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = "LlmResponseValidationError";
  }
}

const structuredParamsSchema = z.object({
  language: z.string().nullable().optional(),
  genres: z.array(z.string()).default([]),
  actors: z.array(z.string()).default([]),
  directors: z.array(z.string()).default([]),
  plot_keywords: z.string().nullable().optional(),
  mood_tags: z
    .array(
      z.enum([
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
      ])
    )
    .default([]),
  media_types: z.array(z.enum(["movie", "tv"])).default(["movie", "tv"]),
  era: z.string().nullable().optional(),
  is_generic: z.boolean().default(false),
});

const suggestionItemSchema = z.object({
  title: z.string().min(1),
  year: z.string().optional().default(""),
  media_type: z.enum(["movie", "tv"]).optional(),
  // Older prompts and the browser-search fallback do not return these; a
  // malformed value is dropped rather than failing the whole payload.
  confidence: z.number().min(0).max(1).optional().catch(undefined),
  reason: z
    .string()
    .transform((value) => value.trim().slice(0, 200))
    .optional()
    .catch(undefined),
});

const suggestionsEnvelopeSchema = z.object({
  results: z.array(suggestionItemSchema).max(5).default([]),
});

function parseJsonObjectSafe(
  text: string | null | undefined,
  label: string
): unknown {
  if (!text) {
    throw new LlmResponseValidationError(`${label}: empty response content`);
  }

  const cleaned = text.replace(/```json|```/gi, "").trim();
  try {
    return JSON.parse(cleaned) as unknown;
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as unknown;
      } catch {
        // fall through to structured error
      }
    }
    throw new LlmResponseValidationError(`${label}: malformed JSON`, {
      payload: cleaned.substring(0, 300),
    });
  }
}

// ─── Main AI Search (Single-Pass) ───────────────────────────────────────────

export async function callGroqWithFallback(
  userQuery: string,
  structuredParams: StructuredParams | null,
  excludedTitles: string[] = []
): Promise<AiSuggestion[]> {
  log.debug(
    `[AI] Processing Single-Pass Search: "${userQuery.substring(0, 50)}..."`
  );
  try {
    const results = await makeGroqRequest(
      userQuery,
      structuredParams,
      excludedTitles
    );
    return results || [];
  } catch (e: any) {
    log.error({ err: String(e.message) }, "[AI] Single-Pass Request failed:");
    throw e;
  }
}

// ─── Keyword Extraction (Fallback) ──────────────────────────────────────────

export async function extractKeywords(query: string): Promise<string> {
  if (!LLM_EXTRACT_KEYWORDS) {
    return extractContentTokens(query, 4).join(" ") || query;
  }

  const extractPrompt = `You are a search engine optimization expert.
    Task: Convert a user's movie description into 3-4 specific search terms for TMDB/Wikipedia.
    Focus on: Plot hooks, actors, and genre. Correct misspellings.
    Example: "recent hindi movie about a man controlling a girl" -> "hindi movie man controlling girl mind psychological"
    Output ONLY the search terms separated by space.
    Query: "${query}"`;

  try {
    const content = await groqChat([{ role: "user", content: extractPrompt }], {
      temperature: 0.1,
      maxTokens: 512,
      label: "extractKeywords",
    });
    return content.trim() || query;
  } catch (e: any) {
    log.warn(
      { err: String(e.message) },
      "[AI] Keyword extraction failed, falling back to raw query:"
    );
    return query;
  }
}

// ─── Web Search Grounding (Tavily -> DuckDuckGo Lite Fallback) ───────────────

let tavilyQuotaExhausted = false;

async function fetchTavilySearch(query: string): Promise<string> {
  if (!TAVILY_API_KEY || tavilyQuotaExhausted) return "";

  try {
    const res = await fetchWithTimeout(
      "https://api.tavily.com/search",
      TAVILY_TIMEOUT_MS,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TAVILY_API_KEY}`,
        },
        body: JSON.stringify({
          query,
          search_depth: "basic",
          max_results: 4,
          include_answer: false,
        }),
      }
    );

    if (res.status === 429 || res.status === 432) {
      tavilyQuotaExhausted = true;
      log.warn(
        { status: res.status },
        "[Search] Tavily quota/rate limit reached; falling back to DuckDuckGo Lite"
      );
      return "";
    }

    if (!res.ok) {
      log.warn(
        { status: res.status },
        "[Search] Tavily search returned non-OK status"
      );
      return "";
    }

    const data = (await res.json()) as {
      results?: Array<{ title?: string; content?: string }>;
    };
    const items = (data.results || [])
      .filter((r) => r.title || r.content)
      .slice(0, 4)
      .map(
        (r) =>
          `[Web] ${(r.title || "").trim()}: ${(r.content || "").replace(/\s+/g, " ").trim().slice(0, 260)}`
      );

    return items.join("\n");
  } catch (e: any) {
    log.warn({ err: String(e.message) }, "[Search] Tavily search failed:");
    return "";
  }
}

// ─── DuckDuckGo Lite Search ─────────────────────────────────────────────────

async function fetchDDGLite(query: string): Promise<string> {
  try {
    const res = await fetchWithTimeout(
      "https://lite.duckduckgo.com/lite/",
      GROUNDING_SOURCE_TIMEOUT_MS,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)",
        },
        body: "q=" + encodeURIComponent(query),
      }
    );
    const html = await res.text();

    const results: string[] = [];
    const titleRegex = /class='result-link'>([^<]+)<\/a>/g;
    const snippetRegex = /class='result-snippet'>([\s\S]*?)<\/td>/g;

    let titleMatch;
    let snippetMatch;

    while ((titleMatch = titleRegex.exec(html)) !== null) {
      snippetMatch = snippetRegex.exec(html);
      if (snippetMatch) {
        const titleText = titleMatch[1].trim();
        const snippetText = snippetMatch[1].replace(/<[^>]*>?/gm, "").trim();
        results.push(`[Web] ${titleText}: ${snippetText}`);
      }
    }
    const cleanResults = results.filter(
      (entry) =>
        !/\b(explained in hindi|movie explanation|film\/movie explained)\b/i.test(
          entry
        )
    );
    return (cleanResults.length > 0 ? cleanResults : results)
      .slice(0, 3)
      .join("\n");
  } catch (e: any) {
    log.warn({ err: String(e.message) }, "[Search] DDG Lite fetch failed:");
    return "";
  }
}

// ─── TMDB Actor Filmography Fetch ───────────────────────────────────────────

/**
 * Grounding hints from a person's TMDB credits: their acting roles, or (for
 * "director") the titles they directed.
 */
async function fetchActorFilmography(
  actorName: string,
  languageCodes: string[],
  mediaTypes: MediaType[],
  credit: "cast" | "director" = "cast"
): Promise<string> {
  try {
    // Step 1: Find the actor on TMDB
    const searchUrl = `https://api.themoviedb.org/3/search/person?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(actorName)}&language=en-US&page=1`;
    const searchRes = await fetchWithTimeout(
      searchUrl,
      GROUNDING_SOURCE_TIMEOUT_MS
    );
    const searchData = (await searchRes.json()) as any;

    const person = searchData.results?.[0];
    if (!person) return "";

    const personId = person.id;
    log.debug(`[Context] Found actor "${actorName}" (ID: ${personId})`);

    // Step 2: Get combined credits
    const creditsUrl = `https://api.themoviedb.org/3/person/${personId}/combined_credits?api_key=${TMDB_API_KEY}&language=en-US`;
    const creditsRes = await fetchWithTimeout(
      creditsUrl,
      GROUNDING_SOURCE_TIMEOUT_MS
    );
    const creditsData = (await creditsRes.json()) as any;

    let castCredits =
      credit === "director"
        ? (creditsData.crew || []).filter((c: any) => c.job === "Director")
        : creditsData.cast || [];

    // Filter by language if specified. An umbrella term yields several codes,
    // so match against any of them rather than a single value.
    if (languageCodes.length > 0) {
      const langFiltered = castCredits.filter((c: any) =>
        languageCodes.includes(c.original_language)
      );
      // If language filter yields results, use them; otherwise keep all (AI will filter)
      if (langFiltered.length > 0) castCredits = langFiltered;
    }

    // Filter by media type
    if (
      mediaTypes &&
      !mediaTypes.includes("movie") &&
      !mediaTypes.includes("tv")
    ) {
      // no valid filter, keep all
    } else if (mediaTypes && mediaTypes.length === 1) {
      castCredits = castCredits.filter(
        (c: any) => c.media_type === mediaTypes[0]
      );
    }

    // Sort by popularity and take top entries
    castCredits.sort(
      (a: any, b: any) => (b.popularity || 0) - (a.popularity || 0)
    );
    const top = castCredits.slice(0, 15);

    return top
      .map((c: any) => {
        const title = c.title || c.name;
        const year = (c.release_date || c.first_air_date || "").substring(0, 4);
        const overview = (c.overview || "").substring(0, 120);
        const tag =
          credit === "director" ? "Director Filmography" : "Actor Filmography";
        return `[${tag}] ${title} (${year}) [${c.media_type}]: ${overview}`;
      })
      .join("\n");
  } catch (e: any) {
    log.warn(
      `[Context] Actor filmography fetch failed for "${actorName}":`,
      e.message
    );
    return "";
  }
}

// ─── TMDB Language-Filtered Discover ────────────────────────────────────────

async function fetchLanguageFilteredDiscover(
  languageCode: string,
  genreIds: number[],
  mediaType: MediaType = "movie"
): Promise<string> {
  try {
    // Pipe = OR in TMDB's discover API (comma = AND, which would require a
    // movie to carry every listed genre at once — see fetchRecommendPool for
    // the full story). Grounding wants "any of these genres", not all.
    const genreParam =
      genreIds.length > 0 ? `&with_genres=${genreIds.join("|")}` : "";
    const url = `https://api.themoviedb.org/3/discover/${mediaType}?api_key=${TMDB_API_KEY}&with_original_language=${languageCode}${genreParam}&sort_by=popularity.desc&page=1`;

    log.debug(
      `[Context] Language-filtered discover: lang=${languageCode}, genres=${genreIds.join(",")}, type=${mediaType}`
    );
    const res = await fetchWithTimeout(url, GROUNDING_SOURCE_TIMEOUT_MS);
    // Without this, a 429 or 401 parses into a body with no `results`, which
    // silently degrades to an empty hint block that looks like "no matches".
    if (!res.ok) throw new Error(`TMDB discover ${res.status}`);
    const data = (await res.json()) as any;

    return (data.results || [])
      .slice(0, 5)
      .map((r: any) => {
        const title = r.title || r.name;
        const year = (r.release_date || r.first_air_date || "").substring(0, 4);
        return `[TMDB Discover] ${title} (${year}): ${(r.overview || "").substring(0, 120)}`;
      })
      .join("\n");
  } catch (e: any) {
    log.warn(
      { err: String(e.message) },
      "[Context] Language-filtered discover failed:"
    );
    return "";
  }
}

async function fetchKeywordMatchedDiscover(
  plotKeywords: string,
  languageCode: string | null,
  genreIds: number[],
  mediaTypes: MediaType[]
): Promise<string> {
  try {
    const searchTerms = extractContentTokens(plotKeywords, 3);
    if (searchTerms.length === 0) return "";

    const keywordIdLists = await Promise.all(
      searchTerms.map(async (term) => {
        const keywordSearchUrl = `https://api.themoviedb.org/3/search/keyword?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(term)}&page=1`;
        const keywordRes = await fetchWithTimeout(
          keywordSearchUrl,
          GROUNDING_SOURCE_TIMEOUT_MS
        );
        if (!keywordRes.ok) return [];
        const keywordData = (await keywordRes.json()) as {
          results?: { id: number; name: string }[];
        };
        return (keywordData.results || []).slice(0, 2).map((k) => k.id);
      })
    );

    const keywordIds = Array.from(new Set(keywordIdLists.flat())).slice(0, 4);
    if (keywordIds.length === 0) return "";

    const withKeywords = keywordIds.join("|");
    // Pipe = OR here too; see the note in fetchLanguageFilteredDiscover.
    const withGenres =
      genreIds.length > 0 ? `&with_genres=${genreIds.join("|")}` : "";
    const withLanguage = languageCode
      ? `&with_original_language=${encodeURIComponent(languageCode)}`
      : "";

    const outputs = await Promise.all(
      mediaTypes.map(async (mediaType) => {
        const discoverUrl = `https://api.themoviedb.org/3/discover/${mediaType}?api_key=${TMDB_API_KEY}&with_keywords=${withKeywords}${withGenres}${withLanguage}&sort_by=popularity.desc&page=1`;
        const discoverRes = await fetchWithTimeout(
          discoverUrl,
          GROUNDING_SOURCE_TIMEOUT_MS
        );
        if (!discoverRes.ok) return "";

        const discoverData =
          (await discoverRes.json()) as TmdbPaginatedResponse;
        return (discoverData.results || [])
          .slice(0, 5)
          .map(
            (r: any) =>
              `[TMDB Keyword Match] ${r.title || r.name} (${(r.release_date || r.first_air_date || "N/A").substring(0, 4)}) [${mediaType}]: ${r.overview || ""}`
          )
          .join("\n");
      })
    );

    return outputs.filter(Boolean).join("\n");
  } catch (e: any) {
    log.warn(
      { err: String(e.message) },
      "[Context] Keyword-matched discover failed:"
    );
    return "";
  }
}

// ─── Enhanced Context Gathering ─────────────────────────────────────────────

/**
 * Assembles grounding context for the main identification prompt (`makeGroqRequest`).
 * Fires several lookups in parallel and concatenates their text into one block that
 * gets injected into the system prompt as "REAL-WORLD DATABASE HINTS".
 */
async function getStableContext(
  userQuery: string,
  structuredParams: StructuredParams | null = null
): Promise<string> {
  const params = structuredParams || getDefaultParams();
  const { baseQuery } = splitRefinementQuery(userQuery);
  // Umbrella terms such as "south indian" cover four industries, so this can
  // return several codes. The first is used where a single value is required.
  const languageCodes = getLanguageCodes(params.language || "");
  const languageCode = languageCodes[0] || null;
  const genreIds = getGenreIds(params.genres);

  // Build a smarter keyword string from structured params (excluding synthetic mood tags)
  const keywordParts: string[] = [];
  if (params.language) keywordParts.push(params.language);
  if (params.actors.length > 0) keywordParts.push(params.actors[0]);
  if (params.plot_keywords) keywordParts.push(params.plot_keywords);
  if (params.genres.length > 0) keywordParts.push(params.genres[0]);
  const keywords = keywordParts.length > 0 ? keywordParts.join(" ") : baseQuery;

  const wikiUrl = (q: string) =>
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&origin=*&srlimit=3`;

  const formatWiki = (data: WikiSearchResponse): string =>
    (data.query?.search || [])
      .map(
        (s: any) => `[Wiki] ${s.title}: ${s.snippet.replace(/<[^>]*>?/gm, "")}`
      )
      .join("\n");

  /**
   * Each source owns its own fetch and its own parsing, and yields a string.
   *
   * The previous version collected raw promises, awaited them with Promise.all
   * and then unpicked the results by array index, type-sniffing the tail to
   * tell a Response from an already-formatted string. That coupled the build
   * order to the parse order, and -- more importantly -- meant one unresponsive
   * source stalled the entire search, because none of the fetches had a
   * deadline.
   */
  const sources: { label: string; run: () => Promise<string> }[] = [];

  if (sourceEnabled("wiki")) {
    sources.push(
      {
        label: "wiki-keywords",
        run: async () =>
          formatWiki(
            (await (
              await fetchWithTimeout(
                wikiUrl(keywords),
                GROUNDING_SOURCE_TIMEOUT_MS
              )
            ).json()) as WikiSearchResponse
          ),
      },
      {
        label: "wiki-raw-query",
        run: async () =>
          formatWiki(
            (await (
              await fetchWithTimeout(
                wikiUrl(baseQuery),
                GROUNDING_SOURCE_TIMEOUT_MS
              )
            ).json()) as WikiSearchResponse
          ),
      }
    );
  }

  // TMDB /search/multi only matches title/person names, so long plot sentences
  // always return 0 results and waste latency.
  const canQueryTmdbMulti =
    keywords.split(/\s+/).length <= 4 ||
    params.actors.length > 0 ||
    params.directors.length > 0;
  if (sourceEnabled("tmdb") && canQueryTmdbMulti) {
    const tmdbQuery = params.actors[0] || params.directors[0] || keywords;
    sources.push({
      label: "tmdb-multi",
      run: async () => {
        const res = await fetchWithTimeout(
          `https://api.themoviedb.org/3/search/multi?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(tmdbQuery)}&language=en-US&page=1`,
          GROUNDING_SOURCE_TIMEOUT_MS
        );
        const data = (await res.json()) as TmdbPaginatedResponse;
        return (data.results || [])
          .filter((r: any) => r.media_type === "movie" || r.media_type === "tv")
          .slice(0, 5)
          .map(
            (r: any) =>
              `[TMDB Candidate] ${r.title || r.name} (${(r.release_date || r.first_air_date || "N/A").substring(0, 4)}) [${r.media_type}]: ${r.overview}`
          )
          .join("\n");
      },
    });
  }

  if (sourceEnabled("ddg") || sourceEnabled("web")) {
    sources.push({
      label: TAVILY_API_KEY && !tavilyQuotaExhausted ? "tavily" : "ddg",
      run: async () => {
        if (TAVILY_API_KEY && !tavilyQuotaExhausted) {
          const tavilyOut = await fetchTavilySearch(baseQuery);
          if (tavilyOut) return tavilyOut;
        }
        return fetchDDGLite(baseQuery);
      },
    });
  }

  if (sourceEnabled("actor") && params.actors.length > 0) {
    sources.push({
      label: "actor-filmography",
      run: () =>
        fetchActorFilmography(
          params.actors[0],
          languageCodes,
          params.media_types
        ),
    });
  }

  if (sourceEnabled("director") && params.directors.length > 0) {
    sources.push({
      label: "director-filmography",
      run: () =>
        fetchActorFilmography(
          params.directors[0],
          languageCodes,
          params.media_types,
          "director"
        ),
    });
  }

  // One discover call per language, capped so an umbrella term like "indian"
  // cannot fan out into a dozen parallel requests.
  if (sourceEnabled("discover") && params.is_generic) {
    const MAX_DISCOVER_SOURCES = 4;
    let discoverCount = 0;
    outer: for (const code of languageCodes) {
      for (const mt of params.media_types) {
        if (discoverCount >= MAX_DISCOVER_SOURCES) break outer;
        discoverCount++;
        sources.push({
          label: `discover-${code}-${mt}`,
          run: () => fetchLanguageFilteredDiscover(code, genreIds, mt),
        });
      }
    }
  }

  // Titles already indexed in pgvector whose plots sit closest to the query.
  // A no-op (no embedding call) unless the database and embeddings are set up.
  if (
    sourceEnabled("semantic") &&
    params.plot_keywords &&
    isDatabaseEnabled() &&
    isEmbeddingsConfigured()
  ) {
    sources.push({
      label: "semantic",
      run: async () => {
        const matches = await semanticSearchByQuery(baseQuery, {
          mediaType:
            params.media_types.length === 1 ? params.media_types[0] : undefined,
          languages: languageCodes.length > 0 ? languageCodes : undefined,
          limit: 10,
          minSimilarity: 0.55,
        });
        return matches
          .slice(0, 5)
          .map(
            (m) =>
              `[Semantic Match] ${m.title} (${(m.release_date || "").slice(0, 4) || "N/A"}) [${m.media_type}]: ${(m.overview || "").slice(0, 160)}`
          )
          .join("\n");
      },
    });
  }

  if (sourceEnabled("keyword") && params.plot_keywords) {
    sources.push({
      label: "tmdb-keyword-discover",
      run: () =>
        fetchKeywordMatchedDiscover(
          params.plot_keywords as string,
          languageCode,
          genreIds,
          params.media_types
        ),
    });
  }

  const started = Date.now();

  // Keep partial successes if the aggregate timeout wins the race.
  const settled: string[] = new Array(sources.length).fill("");
  const sourceTasks = sources.map(async (s, index) => {
    const sourceStart = Date.now();
    const out = await bestEffort(s.label, GROUNDING_SOURCE_TIMEOUT_MS, "", () =>
      s.run()
    );
    settled[index] = out;
    const chars = out?.trim().length ?? 0;
    recordEvalGroundingSource({
      label: s.label,
      ms: Date.now() - sourceStart,
      chars,
      populated: chars > 0,
    });
    return out;
  });

  const allDone = await Promise.race([
    Promise.all(sourceTasks).then(() => true),
    new Promise<boolean>((resolve) =>
      setTimeout(() => resolve(false), GROUNDING_TOTAL_TIMEOUT_MS)
    ),
  ]);

  if (!allDone) {
    log.warn(
      JSON.stringify({
        tag: "grounding",
        source: "total",
        status: "timeout",
        ms: Date.now() - started,
      })
    );
  }

  const parts = settled.filter((p) => p && p.trim().length > 0);

  log.debug(
    JSON.stringify({
      tag: "grounding",
      source: "total",
      ms: Date.now() - started,
      sources: sources.length,
      populated: parts.length,
    })
  );

  if (parts.length === 0) return "No external context available.";

  return `--- REAL-WORLD DATABASE & WEB HINTS ---\n${parts.join("\n")}`;
}

// ─── Find Similar (AI-Powered) ──────────────────────────────────────────────

export async function callGroqSimilar(
  title: string,
  mediaType: MediaType,
  year: string | undefined,
  enrichedData: {
    genres?: string[];
    overview?: string;
    cast?: string[];
    director?: string;
  } = {}
): Promise<AiSuggestion[]> {
  const {
    genres = [],
    overview = "",
    cast = [],
    director = "Unknown",
  } = enrichedData;

  const systemPrompt = `You are a precise media recommendation expert.
    Task: Find 5 titles similar to "${title}" (${year}).
    
    Source media details:
    - Genres: ${genres.join(", ") || "Unknown"}
    - Plot: ${overview || "Not available"}
    - Cast: ${cast.join(", ") || "Unknown"}
    - Director: ${director}
    - Type: ${mediaType}

    Rules:
    1. Match Media Type (${mediaType}).
    2. Prioritize similarity in these dimensions (in order):
       a. Franchise/collection continuity first (sequels, prequels, same saga) when applicable
       b. Thematic/plot similarity — stories with similar narrative arcs or themes
       c. Genre overlap — same genre combination
       d. Cast/director overlap — other works by the same actors or director
       e. Tone and style — similar mood, pacing, cinematographic approach
    3. Return REAL titles only. Do not invent movies.
    4. Prefer titles from the same language/region as the source.
    5. Provide a valid JSON object with a "results" key containing the array of matches. No markdown, no commentary.
    Format: {"results": [{"title": "Title", "year": "YYYY", "media_type": "${mediaType}"}]}`;

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: `Find similar to ${title}` },
  ];

  try {
    const content = await groqChat(messages, {
      temperature: 0.3,
      maxTokens: 2048,
      responseFormat: {
        type: "json_schema",
        json_schema: {
          name: "similar_suggestions",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              results: {
                type: "array",
                maxItems: 5,
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    title: { type: "string" },
                    year: { type: "string" },
                    media_type: { type: "string", enum: ["movie", "tv"] },
                  },
                  required: ["title", "year", "media_type"],
                },
              },
            },
            required: ["results"],
          },
        },
      },
      label: "callGroqSimilar",
    });
    return parseSuggestionsSafe(content, "callGroqSimilar");
  } catch (e: any) {
    log.error({ err: String(e.message) }, "[AI Similar] Error:");
    throw e;
  }
}

// ─── Recommend (AI-Powered) ──────────────────────────────────────────────

const recommendPickSchema = z.object({
  index: z.number().int(),
  reason: z
    .string()
    .transform((value) => value.trim().slice(0, 200))
    .catch(""),
});

const recommendEnvelopeSchema = z.object({
  results: z.array(recommendPickSchema).max(8).default([]),
});

export interface RecommendPick {
  /** Position in the pool that was sent to the model. */
  index: number;
  reason: string;
}

/**
 * Ranks a TMDB candidate pool for a mood/vibe request. The model answers
 * with pool indices, so every pick maps straight back to a real TMDB item —
 * no second title search, and no way to smuggle in an invented title.
 * Out-of-range and duplicate indices are dropped.
 */
export async function callGroqRecommend(
  userQuery: string,
  pool: import("../types/index.js").BasicTmdbResult[]
): Promise<RecommendPick[]> {
  const poolContext = pool
    .map((item, index) => {
      const year = (item.release_date || "").substring(0, 4);
      const genres = (item.genres ?? []).slice(0, 3).join(", ");
      return `[${index}] ${item.title} (${year}) [${item.media_type}${genres ? `; ${genres}` : ""}]: ${(item.overview || "").slice(0, 220)}`;
    })
    .join("\n");

  const systemPrompt = `You are a precise film and TV recommendation expert.
    The candidate pool below was already filtered from TMDB by the user's genre, language and era constraints.
    Pick the titles from the pool that best fit the user's request — their mood, themes and any plot ideas — best first.

    Candidate Pool:
    ${poolContext}

    Rules:
    1. Choose 5-8 titles, referring to each by its [index] in the pool. Never invent titles.
    2. Prefer variety: avoid picking several entries of the same franchise.
    3. For each pick give a "reason": one sentence of at most 120 characters on why it fits this request, mentioning something concrete about the title.
    4. Output a JSON object only, no markdown: {"results": [{"index": 3, "reason": "..."}]}`;

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: `Recommend from the pool for: ${userQuery}` },
  ];

  try {
    const content = await groqChat(messages, {
      temperature: 0.2,
      maxTokens: 2048,
      responseFormat: {
        type: "json_schema",
        json_schema: {
          name: "ranked_recommendations",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              results: {
                type: "array",
                maxItems: 8,
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    index: { type: "integer" },
                    reason: { type: "string" },
                  },
                  required: ["index", "reason"],
                },
              },
            },
            required: ["results"],
          },
        },
      },
      label: "callGroqRecommend",
    });

    const parsed = recommendEnvelopeSchema.safeParse(
      parseJsonObjectSafe(content, "callGroqRecommend")
    );
    if (!parsed.success) {
      log.warn(
        { err: parsed.error.message },
        "[AI Recommend] Invalid ranking payload"
      );
      return [];
    }

    const seen = new Set<number>();
    return parsed.data.results.filter(({ index }) => {
      if (index < 0 || index >= pool.length || seen.has(index)) return false;
      seen.add(index);
      return true;
    });
  } catch (e: any) {
    if (e instanceof LlmResponseValidationError) {
      log.warn({ err: e.message }, "[AI Recommend] Unparseable ranking");
      return [];
    }
    log.error({ err: String(e.message) }, "[AI Recommend] Error:");
    throw e;
  }
}
// ─── Core AI Identification Request ─────────────────────────────────────────

async function makeGroqRequest(
  userQuery: string,
  structuredParams: StructuredParams | null = null,
  excludedTitles: string[] = []
): Promise<AiSuggestion[]> {
  const params = structuredParams || getDefaultParams();
  const externalContext = await getStableContext(userQuery, params);

  // Build structured constraints block
  const constraints = [];
  if (params.language)
    constraints.push(
      `- Language: ${params.language} (MUST be a ${params.language}-language production)`
    );
  if (params.actors.length > 0)
    constraints.push(`- Must star: ${params.actors.join(", ")}`);
  if (params.directors.length > 0)
    constraints.push(`- Directed by: ${params.directors.join(", ")}`);
  if (params.genres.length > 0)
    constraints.push(`- Genre: ${params.genres.join(", ")}`);
  if (params.mood_tags.length > 0)
    constraints.push(
      `- Mood/Vibe: ${params.mood_tags.map((m) => m.replace(/-/g, " ")).join(", ")}`
    );
  if (params.plot_keywords)
    constraints.push(`- Plot elements: ${params.plot_keywords}`);
  if (params.era) constraints.push(`- Era/Period: ${params.era}`);
  if (params.exclude_genres?.length)
    constraints.push(
      `- Must NOT be: ${params.exclude_genres.join(", ")} (the user excluded these genres)`
    );
  if (params.max_runtime)
    constraints.push(`- Runtime: at most ${params.max_runtime} minutes`);
  if (params.providers?.length)
    constraints.push(
      `- Prefer titles streaming on: ${params.providers.join(", ")}`
    );
  constraints.push(
    `- Media types to consider: ${params.media_types.join(", ")}`
  );

  const constraintBlock =
    constraints.length > 0
      ? `\n    HARD CONSTRAINTS FROM USER QUERY (you MUST NOT violate these):\n    ${constraints.join("\n    ")}\n`
      : "";

  // Determine result count guidance
  const resultGuidance = params.plot_keywords
    ? "Return 1-5 titles, best match first. If the plot description is specific enough to identify a single title, return that one. If several titles match the described plot, return them all (up to 5)."
    : "Return 1-5 most relevant titles, best first.";

  /**
   * The hint rules only make sense when there are hints.
   *
   * When every grounding source comes back empty, the original wording still
   * told the model to prioritise a section that did not exist and to be
   * suspicious of any answer missing from it. The observed result was a
   * confident-looking `{"results": []}]}` for a query the model could very
   * likely have answered from its own knowledge.
   */
  const hasHints =
    externalContext.trim().length > 0 &&
    !externalContext.startsWith("No external context available.");

  const hintRules = hasHints
    ? `2. **HINT PRIORITY**: The "REAL-WORLD DATABASE HINTS" section contains actual entries from TMDB, Wikipedia, and actor filmographies. Treat these as strong candidates and prefer them when they match the user's description.
    3. **VERIFY AGAINST HINTS**: If your best guess does not appear in the hints, satisfy yourself that it is a real title before returning it. A title absent from the hints is still valid if you are confident it exists.
    4. **HINT MISMATCH HANDLING**: If hints are present but clearly irrelevant to the specific plot details, do not force a bad match from hints. Use your best real title match instead.`
    : `2. **NO HINTS AVAILABLE**: External lookups returned nothing for this query. Answer from your own knowledge of cinema.
    3. **DO NOT RETURN AN EMPTY LIST** merely because there are no hints. Return your best match and let the caller verify it. Only return an empty list if the description genuinely matches no film or show you know of.`;

  const now = new Date();
  const currentDate = now.toISOString().slice(0, 10);
  const currentYear = now.getFullYear();

  const systemPrompt = `You are a world-class cinema historian and movie identification expert, with deep knowledge of regional and international cinema.
    Today's date is ${currentDate} (current year: ${currentYear}).
    Goal: Identify 1-3 REAL movies or TV shows that match the user's description.

    CRITICAL RULES:
    1. **NO HALLUCINATIONS**: Do not invent titles. Do not return unannounced titles with release years after ${currentYear} unless they are major confirmed productions.
    ${hintRules}
    4. **LANGUAGE LOCK**: If a language is specified in the constraints, you MUST ONLY return titles in that language. A Hindi movie is NOT a substitute for a Marathi movie, and vice versa. A Telugu movie is NOT a substitute for a Tamil movie. Different Indian languages are COMPLETELY DIFFERENT film industries with separate actors, directors, and stories. If the constraint names a region rather than a single language (for example "South Indian"), any of that region's languages is acceptable.
    5. **ACTOR / DIRECTOR LOCK**: If actors are specified, every returned title MUST feature that actor in a significant role. If directors are specified, every returned title MUST be directed by them. Cross-reference with the filmography hints provided.
    6. **MEDIA TYPE**: Return both movies and TV shows unless the user specifically asks for one type. Use the "media_type" field correctly ("movie" or "tv").
    7. **PLOT PRECISION**: Match the SPECIFIC plot elements described. Do not return movies that share only the genre or general theme. For example, if the user says "recalling childhood love", the movie must specifically be about a character reminiscing about a past childhood love — not just any love story.
    8. **REGIONAL CINEMA & OTT EXPERTISE**: For regional cinema and streaming web series (Hindi, Marathi, Tamil, Telugu, Malayalam, etc., across Disney+ Hotstar, Netflix, Amazon Prime Video, ZEE5, SonyLIV, JioCinema), consider recent and non-mainstream titles that match the plot precisely. Never return generic partial words (e.g. "Future", "Phone") or substitute an English show when another language was requested.${
      excludedTitles.length > 0
        ? `\n    9. **EXCLUDED CANDIDATES**: The following titles already failed verification or violated language/media-type constraints—do NOT return them again: ${excludedTitles.join(", ")}.`
        : ""
    }
    ${constraintBlock}
    ${resultGuidance}

    REAL-WORLD DATABASE HINTS:
    ${externalContext}

    Output Requirement: Provide a valid JSON object with a "results" key containing the array of matches. Do not include markdown wraps or extra commentary.
    For each title also give:
    - "confidence": a number from 0 to 1 — how sure you are this title matches the description (1 = certain identification, 0.5 = plausible, below 0.35 = a guess).
    - "reason": one sentence of at most 120 characters naming the concrete plot element that matches (not just the genre).
    Format: {"results": [{"title": "Exact Title", "year": "YYYY", "media_type": "movie or tv", "confidence": 0.9, "reason": "..."}]}`;

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    {
      role: "user",
      content: `Identify the media matching this description: "${userQuery}"`,
    },
  ];

  const content = await groqChat(messages, {
    temperature: 0.1,
    maxTokens: 3072,
    responseFormat: {
      type: "json_schema",
      json_schema: {
        name: "identified_titles",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            results: {
              type: "array",
              maxItems: 5,
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  title: { type: "string" },
                  year: { type: "string" },
                  media_type: { type: "string", enum: ["movie", "tv"] },
                  confidence: { type: "number" },
                  reason: { type: "string" },
                },
                required: [
                  "title",
                  "year",
                  "media_type",
                  "confidence",
                  "reason",
                ],
              },
            },
          },
          required: ["results"],
        },
      },
    },
    label: "makeGroqRequest",
  });

  log.debug(`[AI] Raw Response: ${content?.substring(0, 200)}...`);
  return parseSuggestionsSafe(content, "makeGroqRequest");
}

/**
 * Web-grounded fallback using Groq's built-in `browser_search` tool on
 * `openai/gpt-oss-120b`. Runs only when the structured first pass produced
 * no TMDB-verified matches, because `browser_search` cannot be paired with
 * `response_format: { type: "json_schema" }`.
 */
export async function callGroqBrowserSearch(
  userQuery: string,
  structuredParams: StructuredParams | null = null,
  excludedTitles: string[] = []
): Promise<AiSuggestion[]> {
  if (!GROQ_BROWSER_SEARCH_ENABLED) return [];

  const params = structuredParams || getDefaultParams();
  const { baseQuery } = splitRefinementQuery(userQuery);
  const constraints: string[] = [];
  if (params.language) {
    constraints.push(
      `- Language: ${params.language} (MUST be a ${params.language}-language production)`
    );
  }
  if (params.actors.length > 0) {
    constraints.push(`- Must star: ${params.actors.join(", ")}`);
  }
  if (params.directors.length > 0) {
    constraints.push(`- Directed by: ${params.directors.join(", ")}`);
  }
  if (params.era) {
    constraints.push(`- Era/Period: ${params.era}`);
  }
  constraints.push(`- Media types: ${params.media_types.join(", ")}`);
  if (excludedTitles.length > 0) {
    constraints.push(
      `- Excluded (do NOT return): ${excludedTitles.join(", ")}`
    );
  }

  const now = new Date();
  const currentDate = now.toISOString().slice(0, 10);
  const currentYear = now.getFullYear();

  const systemPrompt = `You are a cinema and OTT series identification expert.
Today's date is ${currentDate} (current year: ${currentYear}).
Use the browser_search tool to search Wikipedia/IMDb/OTT news for the real movie or TV series matching the user's description.

CONSTRAINTS:
${constraints.join("\n")}

RULES:
1. Always search the web using browser_search before answering when the title is not immediately certain.
2. Never return generic partial words (e.g. "Future") or titles in the wrong language.
3. Return ONLY a valid JSON object (no markdown, no explanation) in this exact shape:
{"results": [{"title": "Exact Official Title", "year": "YYYY", "media_type": "movie" or "tv"}]}`;

  try {
    const content = await groqChat(
      [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: `Search the web and identify this title: "${baseQuery}"`,
        },
      ],
      {
        provider: "groq",
        model: GROQ_BROWSER_SEARCH_MODEL,
        tools: [{ type: "browser_search" }],
        responseFormat: null,
        reasoningEffort: "low",
        temperature: 0.1,
        maxTokens: 2048,
        label: "callGroqBrowserSearch",
      }
    );

    log.debug(
      `[AI BrowserSearch] Raw Response: ${content?.substring(0, 200)}...`
    );
    return parseSuggestionsSafe(content, "callGroqBrowserSearch");
  } catch (e: any) {
    log.warn(
      { err: String(e?.message || e) },
      "[AI BrowserSearch] Web-grounded fallback failed:"
    );
    return [];
  }
}

// ─── JSON Parser ────────────────────────────────────────────────────────────

function parseSuggestionsSafe(
  text: string | null | undefined,
  label: string
): AiSuggestion[] {
  try {
    const parsed = parseJsonObjectSafe(text, label);
    const envelope = suggestionsEnvelopeSchema.parse(parsed);
    return envelope.results;
  } catch (error) {
    const err = error as Error;
    log.warn(
      {
        label,
        err: err.message,
        details:
          error instanceof LlmResponseValidationError
            ? error.details
            : undefined,
      },
      "[AI] Suggestion payload validation failed"
    );
    return [];
  }
}
