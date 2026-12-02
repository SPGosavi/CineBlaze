const REFINEMENT_DELIMITER = /;\s*refine with:\s*/i;

/**
 * Separates user base query from conversational refinements appended by the UI
 * (e.g. `"inception; refine with: mind-bending"` -> `{ baseQuery: "inception", refinements: ["mind-bending"] }`).
 */
export function splitRefinementQuery(rawQuery: string): {
  baseQuery: string;
  refinements: string[];
} {
  const trimmed = rawQuery.trim();
  const match = REFINEMENT_DELIMITER.exec(trimmed);
  if (!match) return { baseQuery: trimmed, refinements: [] };

  const baseQuery = trimmed.slice(0, match.index).trim();
  const refinementRaw = trimmed.slice(match.index + match[0].length).trim();
  const refinements = refinementRaw
    ? refinementRaw
        .split(",")
        .map((r) => r.trim())
        .filter(Boolean)
    : [];

  return { baseQuery: baseQuery || trimmed, refinements };
}

const KEYWORD_STOPWORDS = new Set([
  "about",
  "after",
  "all",
  "and",
  "are",
  "based",
  "before",
  "between",
  "boy",
  "can",
  "could",
  "film",
  "films",
  "finds",
  "for",
  "from",
  "get",
  "gets",
  "girl",
  "had",
  "has",
  "have",
  "her",
  "him",
  "his",
  "how",
  "into",
  "its",
  "just",
  "like",
  "man",
  "men",
  "more",
  "movie",
  "movies",
  "new",
  "not",
  "old",
  "one",
  "onto",
  "out",
  "over",
  "person",
  "plot",
  "recent",
  "related",
  "receives",
  "season",
  "series",
  "set",
  "she",
  "show",
  "shows",
  "some",
  "story",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "they",
  "this",
  "through",
  "two",
  "very",
  "web",
  "what",
  "when",
  "where",
  "which",
  "while",
  "who",
  "whose",
  "with",
  "woman",
  "women",
  "would",
]);

/**
 * Extracts up to `maxTokens` short content tokens from a plot description
 * for TMDB `/search/keyword` lookups (which expect 1-word tags, not sentences).
 */
export function extractContentTokens(text: string, maxTokens = 4): string[] {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !KEYWORD_STOPWORDS.has(t));

  return Array.from(new Set(tokens)).slice(0, maxTokens);
}
