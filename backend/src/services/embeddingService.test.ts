import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockGroqEmbed } = vi.hoisted(() => ({
  mockGroqEmbed: vi.fn(),
}));

vi.mock("./llm/groq.js", () => ({
  groqEmbed: mockGroqEmbed,
}));

vi.mock("../db/index.js", () => ({
  isDatabaseEnabled: vi.fn(() => true),
}));

vi.mock("../db/repositories.js", () => ({
  findNearestMediaEmbeddings: vi.fn(async () => []),
  upsertMediaEmbedding: vi.fn(async () => {}),
}));

vi.mock("../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config.js")>();
  return {
    ...actual,
    EMBEDDING_API_KEY: "test-key",
    EMBEDDING_API_URL: "https://example.test/embeddings",
  };
});

import {
  indexMediaEmbeddings,
  isEmbeddingsConfigured,
  resetEmbeddingStateForTests,
  semanticSearchByQuery,
} from "./embeddingService.js";

describe("embeddingService rate-limit cooldown", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetEmbeddingStateForTests();
  });

  it("pauses embeddings after a 429 rate-limit error", async () => {
    mockGroqEmbed.mockRejectedValue(
      new Error("Embedding API rate limit (429) exceeded")
    );

    expect(isEmbeddingsConfigured()).toBe(true);

    await indexMediaEmbeddings([
      {
        id: 1,
        title: "Movie A",
        media_type: "movie",
        overview: "Plot A",
        release_date: "2024-01-01",
        poster_path: null,
        vote_average: 7,
      },
      {
        id: 2,
        title: "Movie B",
        media_type: "movie",
        overview: "Plot B",
        release_date: "2024-01-02",
        poster_path: null,
        vote_average: 8,
      },
    ]);

    expect(isEmbeddingsConfigured()).toBe(false);

    // Subsequent semantic fallback should short-circuit without calling groqEmbed again
    const callsAfterIndex = mockGroqEmbed.mock.calls.length;
    const results = await semanticSearchByQuery("spiderman");
    expect(results).toEqual([]);
    expect(mockGroqEmbed).toHaveBeenCalledTimes(callsAfterIndex);
  });
});
