// backend/src/config.ts
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import type { Providers } from "./types/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, "..", ".env") });

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Environment variable ${name} is missing.`);
  }
  return value.trim();
}

export const GROQ_API_KEY = requireEnv("GROQ_API_KEY");
export const TMDB_API_KEY = requireEnv("TMDB_API_KEY");
export const OMDB_API_KEY = requireEnv("OMDB_API_KEY");

export const NODE_ENV = process.env.NODE_ENV || "development";
export const IS_PRODUCTION = NODE_ENV === "production";

// ─── Optional Infrastructure ────────────────────────────────────────────────
// Every value below is optional by design. The API has to start and serve
// traffic on a laptop with nothing but the three API keys above, so each
// integration degrades instead of throwing: no REDIS_URL falls back to the
// in-process cache, no DATABASE_URL makes persistence a no-op, no
// FIREBASE_PROJECT_ID leaves every request anonymous.
//
// The cost is that a typo in a production env var fails open and quietly
// removes a layer, so `logStartupConfiguration` prints exactly which ones are
// live and `/health` reports them per-dependency.

/** Postgres connection string (Neon, Supabase, Railway, local…). */
export const DATABASE_URL = process.env.DATABASE_URL || null;

/**
 * Database SSL mode override.
 *
 * - "require": always force TLS
 * - "disable": never force TLS
 * - unset: auto (require TLS for non-local hosts)
 */
export const DATABASE_SSL_MODE =
  process.env.DATABASE_SSL_MODE?.trim().toLowerCase() || null;

function isLocalDatabaseUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return (
      hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1"
    );
  } catch {
    // If URL parsing fails, keep the previous safe default behavior.
    return false;
  }
}

/**
 * Whether postgres clients should force TLS.
 *
 * Hosted/serverless Postgres providers usually require TLS even in local
 * development. Auto mode enables TLS for non-local hosts and keeps local
 * docker/native Postgres frictionless.
 */
export const DATABASE_SSL_REQUIRED =
  DATABASE_SSL_MODE === "require"
    ? true
    : DATABASE_SSL_MODE === "disable"
      ? false
      : IS_PRODUCTION || (!!DATABASE_URL && !isLocalDatabaseUrl(DATABASE_URL));

export function normalizePemEnv(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;

  if (trimmed.includes("-----BEGIN")) {
    return trimmed.replace(/\\n/g, "\n");
  }

  // Support base64-encoded PEM certs when PaaS env var UIs strip newlines.
  const decoded = Buffer.from(trimmed, "base64").toString("utf8").trim();
  if (decoded.includes("-----BEGIN")) {
    return decoded;
  }

  return trimmed;
}

/** Redis/Valkey connection string. `rediss://` or `valkeys://` for TLS providers. */
export const REDIS_URL = process.env.REDIS_URL?.trim() || null;

/**
 * Optional PEM CA certificate for Redis/Valkey providers using a private CA
 * (e.g. Aiven for Valkey). Accepts raw PEM, `\n`-escaped PEM, or base64 PEM.
 */
export const REDIS_CA_CERT = normalizePemEnv(process.env.REDIS_CA_CERT);

/**
 * Firebase project id, used to verify ID tokens.
 *
 * Only the project id is needed — tokens are checked against Google's public
 * JWKS, so there is no service-account JSON to provision or rotate.
 */
export const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || null;

/**
 * Shared secret between the Next.js server and this API.
 *
 * When set, requests must present it as `x-api-key`. Unset means the API is
 * open, which is the right default for local development and was the only
 * behaviour before Phase 4.
 */
export const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY || null;

/** Comma-separated list of allowed browser origins. `*` when unset. */
export const CORS_ORIGINS = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

export const SENTRY_DSN = process.env.SENTRY_DSN || null;

export const LOG_LEVEL =
  process.env.LOG_LEVEL || (IS_PRODUCTION ? "info" : "debug");

// ─── Concurrency ────────────────────────────────────────────────────────────

/**
 * Ceiling on simultaneous outbound TMDB/OMDb requests.
 *
 * A cold Discover fans out hard: three shelves x twelve items x roughly three
 * calls each is over a hundred requests fired at once. That is how the
 * connection resets and 429s that Phase 0-3 papered over with retries were
 * being produced in the first place — the retries treated a self-inflicted
 * thundering herd as bad luck.
 */
export const OUTBOUND_CONCURRENCY =
  Number(process.env.OUTBOUND_CONCURRENCY) || 8;

// ─── Rate Limiting ──────────────────────────────────────────────────────────

export const RATE_LIMIT_AI_PER_HOUR =
  Number(process.env.RATE_LIMIT_AI_PER_HOUR) || 30;
export const RATE_LIMIT_TMDB_PER_HOUR =
  Number(process.env.RATE_LIMIT_TMDB_PER_HOUR) || 100;
export const RATE_LIMIT_IP_PER_SECOND =
  Number(process.env.RATE_LIMIT_IP_PER_SECOND) || 10;

/** Set to "true" to disable rate limiting entirely (useful in tests). */
export const RATE_LIMIT_DISABLED = process.env.RATE_LIMIT_DISABLED === "true";

// ─── Background Jobs ────────────────────────────────────────────────────────

/**
 * Whether this process runs the scheduled jobs.
 *
 * Kept behind a flag because the jobs assume a single runner: with more than
 * one instance they would each refresh the same keys. Redis makes that merely
 * wasteful rather than incorrect, but there is no point paying for it twice.
 */
export const ENABLE_BACKGROUND_JOBS =
  process.env.ENABLE_BACKGROUND_JOBS !== "false";

// ─── Groq & Free-Tier LLM / Embedding Configuration ──────────────────────────
export const GROQ_API_URL =
  process.env.GROQ_API_URL || "https://api.groq.com/openai/v1/chat/completions";
export const GROQ_MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-120b";
// Used when the primary model is rate-limited, decommissioned, or returns 5xx errors.
export const GROQ_FALLBACK_MODEL =
  process.env.GROQ_FALLBACK_MODEL || "qwen/qwen3.8-27b";
/**
 * Ordered list of Groq chat models to rotate through before failing over.
 * Using multiple models spreads traffic across separate 10 RPM / 100 RPD buckets.
 */
export const GROQ_MODELS = Array.from(
  new Set(
    (
      process.env.GROQ_MODELS ||
      `${GROQ_MODEL},${GROQ_FALLBACK_MODEL},openai/gpt-oss-20b`
    )
      .split(",")
      .map((m) => m.trim())
      .filter(Boolean)
  )
);
export const GROQ_MAX_RETRIES = Number(process.env.GROQ_MAX_RETRIES) || 2;
export const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS) || 25_000;
export const LLM_MAX_RETRY_WAIT_MS =
  Number(process.env.LLM_MAX_RETRY_WAIT_MS) || 5_000;
export const LLM_TOTAL_TIMEOUT_MS =
  Number(process.env.LLM_TOTAL_TIMEOUT_MS) || 45_000;

/**
 * Built-in Groq `browser_search` tool fallback for obscure/recent titles
 * when the structured first pass returns no verified TMDB matches.
 */
export const GROQ_BROWSER_SEARCH_ENABLED =
  process.env.GROQ_BROWSER_SEARCH_ENABLED !== "false";
export const GROQ_BROWSER_SEARCH_MODEL =
  process.env.GROQ_BROWSER_SEARCH_MODEL || "openai/gpt-oss-120b";

/**
 * Whether `extractStructuredParams` and `extractKeywords` spend an extra LLM
 * call per search. Off by default to preserve free-tier 10 RPM / 100 RPD quota;
 * local heuristic parsing handles language, genre, media type, mood, and era.
 */
export const LLM_EXTRACT_PARAMS = process.env.LLM_EXTRACT_PARAMS === "true";
export const LLM_EXTRACT_KEYWORDS = process.env.LLM_EXTRACT_KEYWORDS === "true";

/**
 * Whether `POST /api/get-similar` uses an LLM call instead of TMDB's native
 * recommendations. Off by default so detail page visits don't drain search RPD.
 */
export const AI_SIMILAR_ENABLED = process.env.AI_SIMILAR_ENABLED === "true";

/**
 * Optional Google AI Studio (Gemini free tier) credentials.
 * Exposes an OpenAI-compatible API for both chat completions and 768-dim
 * Matryoshka embeddings (`gemini-embedding-001`).
 */
export const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim() || null;
export const GEMINI_CHAT_ENABLED = process.env.GEMINI_CHAT_ENABLED !== "false";
export const GEMINI_API_URL =
  process.env.GEMINI_API_URL ||
  "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
export const GEMINI_FALLBACK_MODEL =
  process.env.GEMINI_FALLBACK_MODEL || "gemini-3.8-flash";

/**
 * Optional third OpenAI-compatible chat provider (e.g. Cerebras, OpenRouter
 * `:free`, or Mistral) used as a last-resort backup behind Groq/Gemini.
 */
export const FALLBACK_LLM_API_URL =
  process.env.FALLBACK_LLM_API_URL?.trim() || null;
export const FALLBACK_LLM_API_KEY =
  process.env.FALLBACK_LLM_API_KEY?.trim() || null;
export const FALLBACK_LLM_MODEL =
  process.env.FALLBACK_LLM_MODEL?.trim() || null;
export const FALLBACK_LLM_PROVIDER =
  process.env.FALLBACK_LLM_PROVIDER?.trim() || "fallback";

/**
 * LLM provider preference:
 * - "auto" (default): prefers Gemini when GEMINI_API_KEY is configured and
 *   falls back to Groq; uses Groq directly when GEMINI_API_KEY is unset.
 * - "groq": tries Groq first and falls back to Gemini if configured.
 * - "gemini": tries Gemini first and falls back to Groq.
 */
export const LLM_PROVIDER = (process.env.LLM_PROVIDER?.trim().toLowerCase() ||
  "auto") as "auto" | "gemini" | "groq";

/**
 * Embedding provider configuration (defaults to Gemini's free OpenAI-compatible
 * endpoint when GEMINI_API_KEY is set, since Groq does not host embeddings).
 */
export const EMBEDDING_API_KEY =
  process.env.EMBEDDING_API_KEY?.trim() || GEMINI_API_KEY || null;
export const EMBEDDING_API_URL =
  process.env.EMBEDDING_API_URL?.trim() ||
  (EMBEDDING_API_KEY
    ? "https://generativelanguage.googleapis.com/v1beta/openai/embeddings"
    : "");
export const EMBEDDING_MODEL =
  process.env.EMBEDDING_MODEL?.trim() ||
  process.env.GROQ_EMBEDDING_MODEL?.trim() ||
  "gemini-embedding-001";
export const EMBEDDING_DIMENSIONS =
  Number(process.env.EMBEDDING_DIMENSIONS) || 768;

// Legacy aliases preserved for compatibility
export const GROQ_EMBEDDING_MODEL = EMBEDDING_MODEL;
export const GROQ_EMBEDDING_URL = EMBEDDING_API_URL;

/**
 * Reasoning budget for the gpt-oss models.
 *
 * These are reasoning models, and their reasoning tokens are billed against
 * max_tokens. At the default effort they routinely spend 300-700 tokens
 * thinking before emitting anything, which starved the JSON output and made
 * Groq reject the truncated result with a 400.
 *
 * Every prompt here is structured extraction rather than open-ended
 * reasoning, so "low" is both sufficient and markedly faster. Override with
 * GROQ_REASONING_EFFORT if a future model needs more.
 */
export const GROQ_REASONING_EFFORT = (process.env.GROQ_REASONING_EFFORT ||
  "low") as "low" | "medium" | "high";

// ─── Grounding Context ──────────────────────────────────────────────────────

/**
 * Per-source deadline for the grounding lookups behind /find-movies.
 *
 * TMDB and Wikipedia answer in roughly 130-430ms. The budget exists for the
 * sources that do not: from a datacenter IP some hosts throttle or silently
 * blackhole requests, and node-fetch has no default timeout.
 *
 * Measured at 3000ms this was too generous in practice. DuckDuckGo regularly
 * consumed the full budget and, because the phase waits for its slowest
 * source, single-handedly set grounding latency at ~3s while contributing
 * nothing. At 2000ms a healthy DDG response (~1s) still lands, while a stalled
 * one is dropped before it dominates the phase.
 */
export const GROUNDING_SOURCE_TIMEOUT_MS =
  Number(process.env.GROUNDING_SOURCE_TIMEOUT_MS) || 2000;

/**
 * Backstop across all grounding sources combined. Sources run in parallel, so
 * this should only bite if many of them are simultaneously degraded.
 */
export const GROUNDING_TOTAL_TIMEOUT_MS =
  Number(process.env.GROUNDING_TOTAL_TIMEOUT_MS) || 2500;

/** Optional Tavily free-tier web search key (1,000 credits/mo, no card). */
export const TAVILY_API_KEY = process.env.TAVILY_API_KEY?.trim() || null;
export const TAVILY_TIMEOUT_MS =
  Number(process.env.TAVILY_TIMEOUT_MS) || GROUNDING_SOURCE_TIMEOUT_MS;

/**
 * Comma-separated grounding source toggles for safe A/B retrieval experiments.
 *
 * Example:
 *   GROUNDING_SOURCES=wiki,tmdb,keyword,actor,director,discover,semantic
 *
 * When unset, all sources stay enabled.
 */
export const GROUNDING_SOURCES = new Set(
  (
    process.env.GROUNDING_SOURCES ||
    "wiki,tmdb,ddg,actor,director,discover,keyword,semantic"
  )
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
);

// ─── TMDB ───────────────────────────────────────────────────────────────────

/**
 * Attempts for a TMDB list request before giving up.
 *
 * These calls had no retry at all, so a single dropped connection returned a
 * 500 for the whole endpoint. On the trending shelves that meant one flaky
 * request blanked an entire row, and because the successful shelves were then
 * cached for six hours, a reload appeared to fix it.
 */
export const TMDB_MAX_RETRIES = Number(process.env.TMDB_MAX_RETRIES) || 3;

/**
 * Per-attempt deadline for a TMDB request.
 *
 * The whole retry budget has to fit inside the client's own timeout, which is
 * 15s for the non-AI endpoints. Three attempts at 4s plus roughly 1.5s of
 * backoff lands near 13.5s worst case, so the server gives up and returns an
 * error before the browser abandons the request. A longer per-attempt budget
 * would mean the client timed out first and the retries were wasted work.
 */
export const TMDB_TIMEOUT_MS = Number(process.env.TMDB_TIMEOUT_MS) || 4000;

export const PROVIDERS: Providers = {
  netflix: 8,
  prime: 119,
  hotstar: 122,
};

// ─── Theatrical / Browse ────────────────────────────────────────────────────

/** Regions whose TMDB /movie/now_playing lists mark a title as "in theatres". */
export const THEATRICAL_REGIONS = (process.env.THEATRICAL_REGIONS || "IN,US")
  .split(",")
  .map((region) => region.trim().toUpperCase())
  .filter((region) => /^[A-Z]{2}$/.test(region));

/**
 * Ceiling on OMDb lookups a single genre-browse request may spend when an
 * IMDb or Rotten Tomatoes filter is active. The free OMDb key allows 1,000
 * requests a day; ratings are cached for 24h, so repeat browsing is cheap.
 */
export const BROWSE_MAX_OMDB_LOOKUPS_PER_REQUEST =
  Number(process.env.BROWSE_MAX_OMDB_LOOKUPS_PER_REQUEST) || 60;

/** Typeahead is chatty by nature, so it gets its own, larger bucket. */
export const RATE_LIMIT_SUGGEST_PER_HOUR =
  Number(process.env.RATE_LIMIT_SUGGEST_PER_HOUR) || 600;
