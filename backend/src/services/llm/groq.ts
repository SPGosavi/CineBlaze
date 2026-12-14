import {
  EMBEDDING_API_KEY,
  EMBEDDING_API_URL,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  FALLBACK_LLM_API_KEY,
  FALLBACK_LLM_API_URL,
  FALLBACK_LLM_MODEL,
  FALLBACK_LLM_PROVIDER,
  GEMINI_API_KEY,
  GEMINI_API_URL,
  GEMINI_CHAT_ENABLED,
  GEMINI_FALLBACK_MODEL,
  GEMINI_MODEL,
  GROQ_API_KEY,
  GROQ_API_URL,
  GROQ_MODELS,
  GROQ_MAX_RETRIES,
  GROQ_REASONING_EFFORT,
  LLM_MAX_RETRY_WAIT_MS,
  LLM_PROVIDER,
  LLM_TIMEOUT_MS,
  LLM_TOTAL_TIMEOUT_MS,
} from "../../config.js";
import { fetchWithTimeout } from "../../utils/http.js";
import { sleep, backoffDelay } from "../../utils/retry.js";
import { childLogger } from "../../utils/logger.js";
import type {
  ChatMessage,
  GroqEmbeddingResponse,
  GroqApiError,
  GroqApiResponse,
  GroqChatOptions,
} from "../../types/index.js";
import { recordEvalGroqCall } from "../../eval/telemetry.js";

const log = childLogger("llm:groq");

interface ChatTarget {
  provider: string;
  url: string;
  apiKey: string;
  model: string;
  supportsReasoningEffort: boolean;
}

function isReasoningModel(model: string): boolean {
  return /gpt-oss|qwen3/i.test(model);
}

/** Normalizes an embedding vector to unit L2 norm for cosine similarity. */
export function normalizeL2(vector: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vector.length; i++) {
    sumSq += vector[i] * vector[i];
  }
  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm === 0) return vector;
  return vector.map((v) => v / norm);
}

const UNAVAILABLE_MODEL_TTL_MS = 60 * 60 * 1_000;
const QUOTA_COOLDOWN_MS = 15 * 60 * 1_000;
const MAX_RATE_LIMIT_COOLDOWN_MS = 5 * 60 * 1_000;
const HARD_QUOTA_REGEX =
  /exceeded your current quota|limit:\s*0|per\s*day|PerDay|daily/i;

interface TargetSuspension {
  until: number;
  kind: "dead" | "cooldown";
}

const unavailableTargets = new Map<string, TargetSuspension>();

type StatusError = Error & { status?: number };

function createStatusError(message: string, status: number): StatusError {
  const err = new Error(message) as StatusError;
  err.status = status;
  return err;
}

function extractErrorSummary(payload: unknown): string {
  const item = Array.isArray(payload) ? payload[0] : payload;
  if (!item || typeof item !== "object") return "";
  const errObj = (item as { error?: Record<string, unknown> }).error;
  if (!errObj) return "";

  const baseMessage =
    typeof errObj.message === "string" ? errObj.message.trim() : "";
  const details = Array.isArray(errObj.details) ? errObj.details : [];
  const quotaHints: string[] = [];
  for (const detail of details) {
    if (!detail || typeof detail !== "object") continue;
    const violations = (detail as { violations?: unknown[] }).violations;
    if (!Array.isArray(violations)) continue;
    for (const v of violations) {
      if (!v || typeof v !== "object") continue;
      const quotaId = (v as { quotaId?: unknown }).quotaId;
      const quotaMetric = (v as { quotaMetric?: unknown }).quotaMetric;
      if (typeof quotaId === "string") quotaHints.push(quotaId);
      else if (typeof quotaMetric === "string") quotaHints.push(quotaMetric);
    }
  }

  const combined =
    quotaHints.length > 0
      ? `${baseMessage} [${quotaHints.slice(0, 2).join(", ")}]`
      : baseMessage;
  return combined.slice(0, 300);
}

async function readRateLimitDetail(response: {
  text?: () => Promise<string>;
  json?: () => Promise<unknown>;
}): Promise<string> {
  try {
    if (typeof response.text === "function") {
      const raw = (await response.text()).trim();
      if (!raw) return "";
      try {
        const parsed = JSON.parse(raw) as unknown;
        return extractErrorSummary(parsed) || raw.slice(0, 300);
      } catch {
        return raw.slice(0, 300);
      }
    }
    if (typeof response.json === "function") {
      const parsed = (await response.json()) as unknown;
      return extractErrorSummary(parsed);
    }
  } catch {
    // Best-effort detail extraction only
  }
  return "";
}

function markTargetRateLimited(
  target: ChatTarget,
  detail: string,
  retryAfterHeader: string | null
): void {
  const isHardQuota = HARD_QUOTA_REGEX.test(detail);
  const parsedRetrySec = Number(retryAfterHeader);
  const retryAfterMs =
    Number.isFinite(parsedRetrySec) && parsedRetrySec > 0
      ? parsedRetrySec * 1000
      : 0;

  if (!isHardQuota && retryAfterMs <= LLM_MAX_RETRY_WAIT_MS) {
    return;
  }

  const cooldownMs = isHardQuota
    ? QUOTA_COOLDOWN_MS
    : Math.min(Math.max(retryAfterMs, 30_000), MAX_RATE_LIMIT_COOLDOWN_MS);

  unavailableTargets.set(targetKey(target), {
    until: Date.now() + cooldownMs,
    kind: isHardQuota ? "dead" : "cooldown",
  });
  log.warn(
    {
      provider: target.provider,
      model: target.model,
      cooldownSeconds: Math.round(cooldownMs / 1000),
      reason: detail || undefined,
    },
    "[LLM] Cooling down rate-limited target"
  );
}

function targetKey(target: Pick<ChatTarget, "provider" | "model">): string {
  return `${target.provider}:${target.model}`;
}

function isTargetAvailable(target: ChatTarget, now = Date.now()): boolean {
  const entry = unavailableTargets.get(targetKey(target));
  if (!entry) return true;
  if (now >= entry.until) {
    unavailableTargets.delete(targetKey(target));
    return true;
  }
  return false;
}

function markTargetUnavailable(
  target: ChatTarget,
  status: number,
  message: string
): void {
  const isMissingModel =
    status === 404 || /model_not_found|does not exist|not found/i.test(message);
  if (!isMissingModel) return;

  unavailableTargets.set(targetKey(target), {
    until: Date.now() + UNAVAILABLE_MODEL_TTL_MS,
    kind: "dead",
  });
  log.warn(
    { provider: target.provider, model: target.model, status },
    "[LLM] Model unavailable (404/not found) — skipping for 1 hour"
  );
}

/** Clears cached unavailable-model entries (for unit tests). */
export function resetUnavailableTargetsForTests(): void {
  unavailableTargets.clear();
}

function filterAvailableTargets(targets: ChatTarget[]): ChatTarget[] {
  const now = Date.now();
  const available = targets.filter((t) => isTargetAvailable(t, now));
  if (available.length > 0) return available;

  // If every target is suspended, fall back to temporary cooldown targets
  // before retrying dead (404 / hard-quota) targets.
  const nonDead = targets.filter((t) => {
    const entry = unavailableTargets.get(targetKey(t));
    return !entry || entry.kind !== "dead";
  });
  return nonDead.length > 0 ? nonDead : targets;
}

function buildChatTargets(opts: GroqChatOptions): ChatTarget[] {
  const effectiveProvider = opts.provider || LLM_PROVIDER;
  const hasTools = Boolean(opts.tools && opts.tools.length > 0);

  if (opts.model) {
    if (effectiveProvider === "gemini" && GEMINI_API_KEY && !hasTools) {
      return [
        {
          provider: "gemini",
          url: GEMINI_API_URL,
          apiKey: GEMINI_API_KEY,
          model: opts.model,
          supportsReasoningEffort: false,
        },
      ];
    }
    return [
      {
        provider: "groq",
        url: GROQ_API_URL,
        apiKey: GROQ_API_KEY,
        model: opts.model,
        supportsReasoningEffort: isReasoningModel(opts.model),
      },
    ];
  }

  const groqTargets: ChatTarget[] = GROQ_MODELS.map((model) => ({
    provider: "groq",
    url: GROQ_API_URL,
    apiKey: GROQ_API_KEY,
    model,
    supportsReasoningEffort: isReasoningModel(model),
  }));

  // Tool calls (e.g. Groq built-in browser_search) stay on Groq.
  if (hasTools) {
    return filterAvailableTargets(groqTargets);
  }

  const geminiKey = GEMINI_API_KEY;
  const geminiTargets: ChatTarget[] =
    GEMINI_CHAT_ENABLED && geminiKey
      ? [GEMINI_MODEL, GEMINI_FALLBACK_MODEL].filter(Boolean).map((model) => ({
          provider: "gemini",
          url: GEMINI_API_URL,
          apiKey: geminiKey,
          model,
          supportsReasoningEffort: false,
        }))
      : [];

  const fallbackUrl = FALLBACK_LLM_API_URL;
  const fallbackKey = FALLBACK_LLM_API_KEY;
  const fallbackModel = FALLBACK_LLM_MODEL;
  const extraTargets: ChatTarget[] =
    fallbackUrl && fallbackKey && fallbackModel
      ? [
          {
            provider: FALLBACK_LLM_PROVIDER,
            url: fallbackUrl,
            apiKey: fallbackKey,
            model: fallbackModel,
            supportsReasoningEffort: false,
          },
        ]
      : [];

  const combined =
    effectiveProvider === "groq" || geminiTargets.length === 0
      ? [...groqTargets, ...geminiTargets, ...extraTargets]
      : [...geminiTargets, ...groqTargets, ...extraTargets];
  return filterAvailableTargets(combined);
}

/** Cheap non-cryptographic hash (djb2) used only to correlate log lines for the same query. */
function hashString(str: string): string {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 33) ^ str.charCodeAt(i);
  }
  return (hash >>> 0).toString(16);
}

function logGroqCall(info: Record<string, unknown>, isError = false): void {
  if (isError) {
    log.warn(info, "[LLM] Request issue");
    return;
  }
  log.debug({ payload: JSON.stringify(info) }, `[Groq]`);
}

function getAttemptTimeoutMs(deadlineMs: number): number | null {
  const remaining = deadlineMs - Date.now();
  if (remaining <= 0) return null;
  return Math.min(LLM_TIMEOUT_MS, remaining);
}

/**
 * Returns how many ms to sleep before retrying a 429, or `null` when we
 * should fail over to the next model/provider instead of sleeping.
 */
function resolveRateLimitWaitMs(
  retryAfterHeader: string | null,
  attempt: number,
  hasFallbackTarget: boolean,
  deadlineMs: number
): number | null {
  const remaining = deadlineMs - Date.now();
  if (remaining <= 0) return null;

  const parsedHeader = Number(retryAfterHeader);
  const hasExplicitDelay = Number.isFinite(parsedHeader) && parsedHeader > 0;
  const requestedMs = hasExplicitDelay
    ? parsedHeader * 1000
    : backoffDelay(attempt);

  if (requestedMs > LLM_MAX_RETRY_WAIT_MS && hasFallbackTarget) {
    return null;
  }

  return Math.min(requestedMs, LLM_MAX_RETRY_WAIT_MS, remaining);
}

/**
 * Single entry point for LLM chat-completion calls (Groq + optional Gemini fallback/primary).
 */
export async function groqChat(
  messages: ChatMessage[],
  opts: GroqChatOptions = {}
): Promise<string> {
  const {
    temperature = 0.1,
    maxTokens = 2048,
    responseFormat = null,
    label = "groqChat",
    reasoningEffort = GROQ_REASONING_EFFORT,
    tools,
  } = opts;

  const lastUserMessage =
    [...messages].reverse().find((m) => m.role === "user")?.content || "";
  const queryHash = hashString(lastUserMessage);

  const targets = buildChatTargets(opts);
  const deadlineMs = Date.now() + LLM_TOTAL_TIMEOUT_MS;
  let lastError: StatusError | undefined;
  let sawRateLimit = false;

  for (let targetIndex = 0; targetIndex < targets.length; targetIndex++) {
    const target = targets[targetIndex];
    const { model } = target;
    const hasFallbackTarget = targetIndex < targets.length - 1;

    for (let attempt = 1; attempt <= GROQ_MAX_RETRIES; attempt++) {
      const attemptTimeoutMs = getAttemptTimeoutMs(deadlineMs);
      if (attemptTimeoutMs === null) {
        throw (
          lastError ||
          new Error(`LLM total timeout (${LLM_TOTAL_TIMEOUT_MS}ms) exceeded`)
        );
      }

      const start = Date.now();
      try {
        const body: any = {
          model,
          messages,
          temperature,
          max_tokens: maxTokens,
          stream: false,
        };
        if (tools && tools.length > 0) {
          // Groq's browser_search is incompatible with response_format schemas.
          body.tools = tools;
        } else if (responseFormat) {
          body.response_format = responseFormat;
        }
        if (reasoningEffort && target.supportsReasoningEffort) {
          body.reasoning_effort = reasoningEffort;
        }

        const response = await fetchWithTimeout(target.url, attemptTimeoutMs, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${target.apiKey}`,
          },
          body: JSON.stringify(body),
        });

        const latencyMs = Date.now() - start;

        if (response.status === 429) {
          sawRateLimit = true;
          const retryAfterHeader =
            response.headers?.get?.("retry-after") ?? null;
          const detail = await readRateLimitDetail(response);
          logGroqCall(
            {
              provider: target.provider,
              label,
              model,
              attempt,
              latencyMs,
              status: 429,
              error: detail || undefined,
              queryHash,
            },
            true
          );
          lastError = createStatusError(
            `${target.provider} API rate limit (429) exceeded${detail ? `: ${detail}` : ""}`,
            429
          );
          const isHardQuota = HARD_QUOTA_REGEX.test(detail);
          if (!isHardQuota && attempt < GROQ_MAX_RETRIES) {
            const waitMs = resolveRateLimitWaitMs(
              retryAfterHeader,
              attempt,
              hasFallbackTarget,
              deadlineMs
            );
            if (waitMs !== null) {
              await sleep(waitMs);
              continue;
            }
          }
          markTargetRateLimited(target, detail, retryAfterHeader);
          break;
        }

        if (!response.ok) {
          const errorBody = (await response
            .json()
            .catch(() => ({}))) as GroqApiError;
          const message =
            errorBody.error?.message ||
            `${target.provider} API error: ${response.status}`;
          const failedGeneration = errorBody.error?.failed_generation;
          logGroqCall(
            {
              provider: target.provider,
              label,
              model,
              attempt,
              latencyMs,
              status: response.status,
              error: message,
              queryHash,
            },
            true
          );
          if (failedGeneration) {
            log.warn(
              `[LLM] failed_generation (${failedGeneration.length} chars, label=${label}): ${failedGeneration.slice(0, 300)}`
            );
          }
          markTargetUnavailable(target, response.status, message);
          lastError = new Error(message);

          if (response.status >= 500 && attempt < GROQ_MAX_RETRIES) {
            const sleepMs = Math.min(
              backoffDelay(attempt),
              Math.max(0, deadlineMs - Date.now())
            );
            if (sleepMs > 0) {
              await sleep(sleepMs);
              continue;
            }
          }
          break;
        }

        const data = (await response.json()) as GroqApiResponse;
        const usage = data.usage || {};
        logGroqCall({
          provider: target.provider,
          label,
          model,
          attempt,
          latencyMs,
          status: 200,
          queryHash,
          promptTokens: usage.prompt_tokens,
          completionTokens: usage.completion_tokens,
        });
        recordEvalGroqCall({
          label,
          model,
          promptTokens: usage.prompt_tokens ?? 0,
          completionTokens: usage.completion_tokens ?? 0,
        });

        const finishReason = data.choices?.[0]?.finish_reason;
        if (finishReason === "length") {
          log.warn(
            `[LLM] Response truncated: hit max_tokens=${maxTokens} (label=${label}, model=${model}). Raise maxTokens or lower reasoningEffort.`
          );
        }

        const content = data.choices?.[0]?.message?.content;
        if (!content) {
          lastError = new Error(
            `${target.provider} API returned an empty response`
          );
          break;
        }
        return content;
      } catch (e: any) {
        const latencyMs = Date.now() - start;
        logGroqCall(
          {
            provider: target.provider,
            label,
            model,
            attempt,
            latencyMs,
            error: e.message,
            queryHash,
          },
          true
        );
        lastError = e;
        if (attempt < GROQ_MAX_RETRIES) {
          const sleepMs = Math.min(
            backoffDelay(attempt),
            Math.max(0, deadlineMs - Date.now())
          );
          if (sleepMs > 0) {
            await sleep(sleepMs);
            continue;
          }
        }
      }
    }
  }

  if (lastError && sawRateLimit && lastError.status !== 429) {
    lastError.status = 429;
  }

  throw lastError || new Error("LLM request failed for an unknown reason");
}

/**
 * Single entry point for embedding calls (Gemini free tier / custom OpenAI-compatible endpoint).
 * Requests 768-dim vectors when supported and L2-normalizes the result for pgvector.
 */
export async function groqEmbed(
  input: string,
  opts: { model?: string; label?: string; dimensions?: number } = {}
): Promise<number[]> {
  if (!EMBEDDING_API_URL) {
    throw new Error(
      "Embedding provider not configured (set GEMINI_API_KEY or EMBEDDING_API_URL)"
    );
  }

  const model = opts.model || EMBEDDING_MODEL;
  const label = opts.label || "groqEmbed";
  const dimensions = opts.dimensions ?? EMBEDDING_DIMENSIONS;
  const queryHash = hashString(input);
  let lastError: Error | undefined;

  const shouldPassDimensions =
    dimensions > 0 &&
    (EMBEDDING_API_URL.includes("googleapis.com") ||
      /gemini-embedding|text-embedding-3/i.test(model));

  const deadlineMs = Date.now() + LLM_TOTAL_TIMEOUT_MS;

  for (let attempt = 1; attempt <= GROQ_MAX_RETRIES; attempt++) {
    const attemptTimeoutMs = getAttemptTimeoutMs(deadlineMs);
    if (attemptTimeoutMs === null) {
      throw (
        lastError ||
        new Error(
          `Embedding total timeout (${LLM_TOTAL_TIMEOUT_MS}ms) exceeded`
        )
      );
    }

    const start = Date.now();
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (EMBEDDING_API_KEY) {
        headers.Authorization = `Bearer ${EMBEDDING_API_KEY}`;
      }

      const payload: Record<string, unknown> = { model, input };
      if (shouldPassDimensions) {
        payload.dimensions = dimensions;
      }

      const response = await fetchWithTimeout(
        EMBEDDING_API_URL,
        attemptTimeoutMs,
        {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        }
      );

      const latencyMs = Date.now() - start;

      if (response.status === 429) {
        const detail = await readRateLimitDetail(response);
        logGroqCall(
          {
            label,
            model,
            attempt,
            latencyMs,
            status: 429,
            error: detail || undefined,
            queryHash,
          },
          true
        );
        lastError = createStatusError(
          `Embedding API rate limit (429) exceeded${detail ? `: ${detail}` : ""}`,
          429
        );
        if (attempt < GROQ_MAX_RETRIES) {
          const waitMs = resolveRateLimitWaitMs(
            response.headers?.get?.("retry-after") ?? null,
            attempt,
            false,
            deadlineMs
          );
          if (waitMs !== null) {
            await sleep(waitMs);
            continue;
          }
        }
        break;
      }

      if (!response.ok) {
        const errorBody = (await response
          .json()
          .catch(() => ({}))) as GroqApiError;
        const message =
          errorBody.error?.message ||
          `Embeddings API error: ${response.status}`;
        logGroqCall(
          {
            label,
            model,
            attempt,
            latencyMs,
            status: response.status,
            error: message,
            queryHash,
          },
          true
        );
        lastError = new Error(message);
        if (response.status >= 500 && attempt < GROQ_MAX_RETRIES) {
          const sleepMs = Math.min(
            backoffDelay(attempt),
            Math.max(0, deadlineMs - Date.now())
          );
          if (sleepMs > 0) {
            await sleep(sleepMs);
            continue;
          }
        }
        break;
      }

      const data = (await response.json()) as GroqEmbeddingResponse;
      const embedding = data.data?.[0]?.embedding;
      if (!Array.isArray(embedding) || embedding.length === 0) {
        lastError = new Error("Embeddings API returned empty embedding");
        break;
      }

      logGroqCall({
        label,
        model,
        attempt,
        latencyMs,
        status: 200,
        queryHash,
        promptTokens: data.usage?.prompt_tokens,
      });

      return normalizeL2(embedding);
    } catch (e: unknown) {
      const latencyMs = Date.now() - start;
      const error = e as Error;
      logGroqCall(
        {
          label,
          model,
          attempt,
          latencyMs,
          error: error.message,
          queryHash,
        },
        true
      );
      lastError = error;
      if (attempt < GROQ_MAX_RETRIES) {
        const sleepMs = Math.min(
          backoffDelay(attempt),
          Math.max(0, deadlineMs - Date.now())
        );
        if (sleepMs > 0) {
          await sleep(sleepMs);
          continue;
        }
      }
    }
  }

  throw lastError || new Error("Embedding request failed");
}
