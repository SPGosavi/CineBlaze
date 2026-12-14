import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  groqChat,
  groqEmbed,
  normalizeL2,
  resetUnavailableTargetsForTests,
} from "./groq.js";
import fetch from "node-fetch";

vi.mock("node-fetch", () => ({
  default: vi.fn(),
}));

describe("llm/groq service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetUnavailableTargetsForTests();
  });

  it("returns message content on successful chat completion", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                recommendations: ["Inception", "Interstellar"],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 50, completion_tokens: 30 },
      }),
    } as any);

    const result = await groqChat([
      { role: "user", content: "Recommend mind-bending sci-fi" },
    ]);
    expect(result).toContain("Inception");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("retries on 429 rate limits and succeeds on subsequent attempt", async () => {
    // 1st attempt: 429 rate limit
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: { get: () => "0" },
      text: async () =>
        JSON.stringify({ error: { message: "Rate limit exceeded" } }),
    } as any);

    // 2nd attempt: 200 OK
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: "Success response after 429" } }],
      }),
    } as any);

    const result = await groqChat([{ role: "user", content: "Hello" }], {
      maxTokens: 100,
    });
    expect(result).toBe("Success response after 429");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("throws an error when all retries and fallback models fail", async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 500,
      headers: { get: () => null },
      text: async () => "Internal Server Error",
    } as any);

    await expect(
      groqChat([{ role: "user", content: "Fail test" }])
    ).rejects.toThrow();
  });

  it("omits response_format when tools (e.g. browser_search) are supplied", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content:
                '{"results":[{"title":"Taaza Khabar","year":"2023","media_type":"tv"}]}',
            },
          },
        ],
      }),
    } as any);

    await groqChat([{ role: "user", content: "Find Taaza Khabar" }], {
      tools: [{ type: "browser_search" }],
      responseFormat: { type: "json_object" },
    });

    const [, init] = vi.mocked(fetch).mock.calls[0] as [
      string,
      { body: string },
    ];
    const sent = JSON.parse(init.body);
    expect(sent.tools).toEqual([{ type: "browser_search" }]);
    expect(sent.response_format).toBeUndefined();
  });

  it("attaches an AbortSignal timeout to LLM fetch calls", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: "ok" } }],
      }),
    } as any);

    await groqChat([{ role: "user", content: "Hello" }]);

    const [, init] = vi.mocked(fetch).mock.calls[0] as [
      string,
      { signal?: AbortSignal },
    ];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("fails over immediately to the fallback target when 429 retry-after exceeds max wait", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: { get: () => "60" },
        text: async () => "Too Many Requests",
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: "Fallback succeeded" } }],
        }),
      } as any);

    const started = Date.now();
    const result = await groqChat([{ role: "user", content: "Hello" }]);
    expect(result).toBe("Fallback succeeded");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("remembers 404 models and skips them on subsequent calls", async () => {
    vi.mocked(fetch)
      // Call 1: first target 404s, second target succeeds
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ error: { message: "Model not found" } }),
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: "First call ok" } }],
        }),
      } as any)
      // Call 2: should skip the 404 target and hit the working target directly
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: "Second call ok" } }],
        }),
      } as any);

    expect(await groqChat([{ role: "user", content: "One" }])).toBe(
      "First call ok"
    );
    expect(await groqChat([{ role: "user", content: "Two" }])).toBe(
      "Second call ok"
    );
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("attaches status 429 and cools down targets returning hard quota (limit: 0) 429s", async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 429,
      headers: { get: () => null },
      text: async () =>
        JSON.stringify({
          error: { message: "Quota exceeded for metric: limit: 0" },
        }),
    } as any);

    await expect(
      groqChat([{ role: "user", content: "Hello" }], {
        provider: "gemini",
        model: "gemini-3.5-flash-lite",
      })
    ).rejects.toMatchObject({
      status: 429,
      message: expect.stringContaining("limit: 0"),
    });

    // Hard-quota 429 should not waste retries on the same target
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("unwraps Google JSON array 429 errors and cools down 'exceeded your current quota' immediately", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: { get: () => null },
        text: async () =>
          JSON.stringify([
            {
              error: {
                code: 429,
                message:
                  "You exceeded your current quota, please check your plan and billing details.",
                details: [
                  {
                    violations: [
                      {
                        quotaId:
                          "GenerateRequestsPerDayPerProjectPerModel-FreeTier",
                      },
                    ],
                  },
                ],
              },
            },
          ]),
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: "Groq succeeded" } }],
        }),
      } as any);

    // First call hits Gemini 429 array error, fails over immediately to Groq
    const res1 = await groqChat([{ role: "user", content: "Hello" }]);
    expect(res1).toBe("Groq succeeded");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("L2-normalizes embedding vectors and rejects unconfigured embedding requests", async () => {
    const normalized = normalizeL2([3, 4]);
    expect(normalized[0]).toBeCloseTo(0.6, 5);
    expect(normalized[1]).toBeCloseTo(0.8, 5);

    await expect(groqEmbed("hello")).rejects.toThrow(/not configured/i);
  });
});
