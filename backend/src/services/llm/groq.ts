import fetch from "node-fetch";
import {
  EMBEDDING_API_KEY,
  EMBEDDING_API_URL,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  GEMINI_API_KEY,
  GEMINI_API_URL,
  GEMINI_FALLBACK_MODEL,
  GEMINI_MODEL,
  GROQ_API_KEY,
  GROQ_API_URL,
  GROQ_MODEL,
  GROQ_FALLBACK_MODEL,
  GROQ_MAX_RETRIES,
  GROQ_REASONING_EFFORT,
  LLM_PROVIDER,
} from "../../config.js";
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
  provider: "groq" | "gemini";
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

  const groqTargets: ChatTarget[] = [GROQ_MODEL, GROQ_FALLBACK_MODEL]
    .filter(Boolean)
    .map((model) => ({
      provider: "groq" as const,
      url: GROQ_API_URL,
      apiKey: GROQ_API_KEY,
      model,
      supportsReasoningEffort: isReasoningModel(model),
    }));

  // Tool calls (e.g. Groq built-in browser_search) stay on Groq.
  const geminiKey = GEMINI_API_KEY;
  if (hasTools || !geminiKey) {
    return groqTargets;
  }

  const geminiTargets: ChatTarget[] = [GEMINI_MODEL, GEMINI_FALLBACK_MODEL]
    .filter(Boolean)
    .map((model) => ({
      provider: "gemini" as const,
      url: GEMINI_API_URL,
      apiKey: geminiKey,
      model,
      supportsReasoningEffort: false,
    }));

  if (effectiveProvider === "groq") {
    return [...groqTargets, ...geminiTargets];
  }
  return [...geminiTargets, ...groqTargets];
}

/** Cheap non-cryptographic hash (djb2) used only to correlate log lines for the same query. */
function hashString(str: string): string {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 33) ^ str.charCodeAt(i);
  }
  return (hash >>> 0).toString(16);
}

function logGroqCall(info: Record<string, unknown>): void {
  log.debug({ payload: JSON.stringify(info) }, `[Groq]`);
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
  let lastError: Error | undefined;

  for (const target of targets) {
    const { model } = target;
    for (let attempt = 1; attempt <= GROQ_MAX_RETRIES; attempt++) {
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

        const response = await fetch(target.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${target.apiKey}`,
          },
          body: JSON.stringify(body),
        });

        const latencyMs = Date.now() - start;

        if (response.status === 429) {
          const retryAfterHeader = Number(response.headers.get("retry-after"));
          const waitMs =
            Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
              ? retryAfterHeader * 1000
              : backoffDelay(attempt);
          logGroqCall({
            provider: target.provider,
            label,
            model,
            attempt,
            latencyMs,
            status: 429,
            queryHash,
          });
          lastError = new Error(
            `${target.provider} API rate limit (429) exceeded`
          );
          if (attempt < GROQ_MAX_RETRIES) {
            await sleep(waitMs);
            continue;
          }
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
          logGroqCall({
            provider: target.provider,
            label,
            model,
            attempt,
            latencyMs,
            status: response.status,
            error: message,
            queryHash,
          });
          if (failedGeneration) {
            log.warn(
              `[LLM] failed_generation (${failedGeneration.length} chars, label=${label}): ${failedGeneration.slice(0, 300)}`
            );
          }
          lastError = new Error(message);

          if (response.status >= 500 && attempt < GROQ_MAX_RETRIES) {
            await sleep(backoffDelay(attempt));
            continue;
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
        logGroqCall({
          provider: target.provider,
          label,
          model,
          attempt,
          latencyMs,
          error: e.message,
          queryHash,
        });
        lastError = e;
        if (attempt < GROQ_MAX_RETRIES) {
          await sleep(backoffDelay(attempt));
          continue;
        }
      }
    }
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

  for (let attempt = 1; attempt <= GROQ_MAX_RETRIES; attempt++) {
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

      const response = await fetch(EMBEDDING_API_URL, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });

      const latencyMs = Date.now() - start;

      if (response.status === 429) {
        const retryAfterHeader = Number(response.headers.get("retry-after"));
        const waitMs =
          Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
            ? retryAfterHeader * 1000
            : backoffDelay(attempt);
        logGroqCall({
          label,
          model,
          attempt,
          latencyMs,
          status: 429,
          queryHash,
        });
        lastError = new Error("Embedding API rate limit (429) exceeded");
        if (attempt < GROQ_MAX_RETRIES) {
          await sleep(waitMs);
          continue;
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
        logGroqCall({
          label,
          model,
          attempt,
          latencyMs,
          status: response.status,
          error: message,
          queryHash,
        });
        lastError = new Error(message);
        if (response.status >= 500 && attempt < GROQ_MAX_RETRIES) {
          await sleep(backoffDelay(attempt));
          continue;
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
      logGroqCall({
        label,
        model,
        attempt,
        latencyMs,
        error: error.message,
        queryHash,
      });
      lastError = error;
      if (attempt < GROQ_MAX_RETRIES) {
        await sleep(backoffDelay(attempt));
        continue;
      }
    }
  }

  throw lastError || new Error("Embedding request failed");
}
