import type {
  AiSuggestion,
  BasicTmdbResult,
  EnrichedMedia,
  StructuredParams,
} from "../types/index.js";
import { getGenreIds } from "../utils/languageMap.js";
import { extractContentTokens } from "../utils/queryParser.js";
import { eraToDateRange } from "../utils/queryConstraints.js";

/** Confidence assumed when the model (or an older prompt) gave none. */
const DEFAULT_CONFIDENCE = 0.5;
/** Low-confidence guesses are dropped only when a confident match exists. */
const DROP_BELOW = 0.35;
const CONFIDENT_AT = 0.7;

export interface AiMatch {
  item: EnrichedMedia;
  suggestion: AiSuggestion;
}

export interface RankingConstraints {
  params: StructuredParams | null;
  /** Language codes the user asked for; empty = any. */
  languages: string[];
}

/** Share of the query's content words that appear in the overview (0–1). */
export function overviewOverlap(query: string, overview: string): number {
  const queryTokens = extractContentTokens(query, 12);
  if (queryTokens.length === 0 || !overview) return 0;
  const overviewTokens = new Set(extractContentTokens(overview, 200));
  const hits = queryTokens.filter(
    (token) =>
      overviewTokens.has(token) ||
      // Cheap stemming: "heists" / "heist", "robbing" / "robbery".
      [...overviewTokens].some(
        (o) =>
          o.length >= 5 &&
          token.length >= 5 &&
          o.slice(0, 5) === token.slice(0, 5)
      )
  );
  return hits.length / queryTokens.length;
}

function genreIdsOf(item: BasicTmdbResult): number[] {
  return getGenreIds(item.genres ?? []);
}

/**
 * Fraction of the query's hard constraints this title satisfies (1 when the
 * query set none). Unknown data (no runtime yet) counts as satisfied.
 */
export function constraintScore(
  item: EnrichedMedia | BasicTmdbResult,
  { params, languages }: RankingConstraints
): number {
  const checks: boolean[] = [];

  if (languages.length > 0) {
    checks.push(languages.includes(item.original_language ?? ""));
  }
  if (params?.media_types?.length === 1) {
    checks.push(item.media_type === params.media_types[0]);
  }
  const range = eraToDateRange(params?.era);
  if (range) {
    const date = item.release_date ?? "";
    checks.push(Boolean(date) && date >= range.gte && date <= range.lte);
  }
  if (params?.exclude_genres?.length) {
    const excluded = new Set(getGenreIds(params.exclude_genres));
    checks.push(!genreIdsOf(item).some((id) => excluded.has(id)));
  }
  if (params?.max_runtime) {
    const runtime = (item as EnrichedMedia).runtime;
    checks.push(!runtime || runtime <= params.max_runtime);
  }

  if (checks.length === 0) return 1;
  return checks.filter(Boolean).length / checks.length;
}

/**
 * Orders verified AI matches by
 *   0.6 × confidence + 0.25 × overview overlap + 0.15 × constraint score
 * (plus a small nudge for the model's own ordering), drops weak guesses when
 * a confident one exists, and stamps each item with its reason.
 */
export function rankAiMatches(
  query: string,
  matches: AiMatch[],
  constraints: RankingConstraints
): EnrichedMedia[] {
  if (matches.length === 0) return [];

  const confident = matches.some(
    (m) => (m.suggestion.confidence ?? DEFAULT_CONFIDENCE) >= CONFIDENT_AT
  );

  const scored = matches
    .map((match, index) => {
      const confidence = match.suggestion.confidence ?? DEFAULT_CONFIDENCE;
      const score =
        0.6 * confidence +
        0.25 * overviewOverlap(query, match.item.overview ?? "") +
        0.15 * constraintScore(match.item, constraints) +
        0.05 * (1 - index / matches.length);
      return { match, confidence, score };
    })
    .filter(({ confidence }) => !confident || confidence >= DROP_BELOW)
    .sort((a, b) => b.score - a.score);

  const seen = new Set<string>();
  const ranked: EnrichedMedia[] = [];
  for (const { match } of scored) {
    const key = `${match.item.media_type}:${match.item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ranked.push({
      ...match.item,
      match_kind: "exact",
      ...(match.suggestion.reason
        ? { match_reason: match.suggestion.reason }
        : {}),
    });
  }
  return ranked;
}

/**
 * Picks "you may also mean" candidates from a TMDB recommendation list:
 * not already shown, reasonably voted, and within every hard constraint.
 */
export function pickRelatedCandidates(
  candidates: BasicTmdbResult[],
  shown: EnrichedMedia[],
  constraints: RankingConstraints,
  limit: number
): BasicTmdbResult[] {
  const shownKeys = new Set(shown.map((s) => `${s.media_type}:${s.id}`));
  return candidates
    .filter(
      (c) =>
        !shownKeys.has(`${c.media_type}:${c.id}`) &&
        (c.vote_count ?? 0) >= 30 &&
        constraintScore(c, constraints) === 1
    )
    .slice(0, Math.max(0, limit));
}
