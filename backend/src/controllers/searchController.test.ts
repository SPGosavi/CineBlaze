import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Request, Response } from "express";
import type { EnrichedMedia } from "../types/index.js";

vi.mock("../cache/index.js", () => ({
  get: vi.fn(async () => undefined),
  set: vi.fn(async () => {}),
  CacheKeys: {
    search: (mode: string, description: string) =>
      `search:${mode}:${description.toLowerCase().trim()}`,
    directSearch: (query: string) =>
      `directSearch:${query.toLowerCase().trim()}`,
    details: (type: string, id: number) => `details:${type}:${id}`,
    detailsByTitle: (title: string, year?: string, mediaType?: string) =>
      `details:title:${title}:${year ?? ""}:${mediaType ?? ""}`,
    similarById: (type: string, id: number) => `similar:v2:${type}:${id}`,
    similar: (type: string, title: string, year?: string) =>
      `similar:${type}:${title.toLowerCase().trim()}:${year ?? ""}`,
  },
}));

vi.mock("../services/aiService.js", () => ({
  extractStructuredParams: vi.fn(),
  callGroqWithFallback: vi.fn(),
  callGroqBrowserSearch: vi.fn(async () => []),
  extractKeywords: vi.fn(async () => "hindi news future phone"),
  callGroqSimilar: vi.fn(async () => []),
  callGroqRecommend: vi.fn(async () => []),
}));

vi.mock("../services/tmdbService.js", () => ({
  fetchEnrichedData: vi.fn(),
  fetchFullDetailsById: vi.fn(async () => null),
  getNativeTmdbRecommendations: vi.fn(async () => []),
  enrichWithDeepData: vi.fn(async (items: unknown[]) => items),
  searchTmdbDirect: vi.fn(async () => []),
  searchTmdbDirectDetailed: vi.fn(async () => ({
    results: [],
    people: [],
    hasTitleMatch: false,
  })),
  fetchSuggestions: vi.fn(async () => []),
  titleSimilarity: vi.fn(() => 0),
  splitTrailingYear: vi.fn((text: string) => ({ text, year: null })),
  fetchTmdbRecommendationsById: vi.fn(async () => []),
  resolveKeywordIds: vi.fn(async () => []),
  normalizeTitle: (value: string) => value.toLowerCase(),
  fetchWatchProviders: vi.fn(async () => []),
  fetchRecommendPool: vi.fn(async () => []),
}));

vi.mock("../services/embeddingService.js", () => ({
  indexMediaEmbeddings: vi.fn(async () => {}),
  semanticSearchByQuery: vi.fn(async () => []),
}));

vi.mock("../services/rankingService.js", () => ({
  applyClickFeedbackPriors: vi.fn(async (items: unknown[]) => items),
}));

vi.mock("../db/repositories.js", () => ({
  recordSearch: vi.fn(async () => {}),
  recordSearchSelection: vi.fn(async () => {}),
  recordWatchEvent: vi.fn(async () => {}),
}));

import {
  extractStructuredParams,
  callGroqWithFallback,
  callGroqBrowserSearch,
  callGroqSimilar,
  callGroqRecommend,
} from "../services/aiService.js";
import {
  fetchEnrichedData,
  getNativeTmdbRecommendations,
  searchTmdbDirect,
  titleSimilarity,
  searchTmdbDirectDetailed,
  fetchRecommendPool,
  fetchTmdbRecommendationsById,
} from "../services/tmdbService.js";
import { semanticSearchByQuery } from "../services/embeddingService.js";
import * as cache from "../cache/index.js";
import {
  findMovies,
  directSearch,
  getSimilar,
  isGenericBrowsingQuery,
  isLikelyTitleQuery,
} from "./searchController.js";

function createMockRes() {
  const headers = new Map<string, string>();
  const res = {
    statusCode: 200,
    payload: null as unknown,
    headers,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
    json(body: unknown) {
      this.payload = body;
      return this;
    },
    end() {
      return this;
    },
  };
  return res;
}

describe("searchController findMovies", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("retries with excludedTitles when initial AI guess fails language/TMDB validation", async () => {
    vi.mocked(extractStructuredParams).mockResolvedValueOnce({
      language: "hindi",
      genres: [],
      actors: [],
      directors: [],
      plot_keywords: "man receives news of future events on his phone",
      mood_tags: [],
      media_types: ["tv"],
      era: null,
      is_generic: false,
    });

    vi.mocked(callGroqWithFallback)
      .mockResolvedValueOnce([
        { title: "Future", year: "2022", media_type: "tv" },
      ])
      .mockResolvedValueOnce([
        { title: "Taaza Khabar", year: "2023", media_type: "tv" },
      ]);

    vi.mocked(fetchEnrichedData)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 203832,
        title: "Taaza Khabar",
        media_type: "tv",
        release_date: "2023-01-05",
        overview: "A caretaker gets future news.",
        poster_path: "/tk.jpg",
        vote_average: 7.5,
        original_language: "hi",
        imdb_rating: null,
        rotten_tomatoes: null,
      });

    const req = {
      body: {
        description:
          "A hindi series about a man who gets news of future events on his phone",
        mode: "ai",
      },
      user: null,
    } as unknown as Request;
    const res = createMockRes();

    await findMovies(req, res as unknown as Response);

    expect(callGroqWithFallback).toHaveBeenCalledTimes(2);
    expect(vi.mocked(callGroqWithFallback).mock.calls[1][2]).toEqual([
      "Future",
    ]);
    expect(fetchEnrichedData).toHaveBeenCalledWith(
      "Future",
      "2022",
      "tv",
      ["hi"],
      true
    );
    expect(res.headers.get("x-resolved-by")).toBe("ai");
    expect(
      (res.payload as { movies: Array<{ title: string }> }).movies
    ).toHaveLength(1);
    expect(
      (res.payload as { movies: Array<{ title: string }> }).movies[0].title
    ).toBe("Taaza Khabar");
  });

  it("skips direct TMDB sentence search on long plot queries and passes expectedLanguages to semantic fallback", async () => {
    vi.mocked(extractStructuredParams).mockResolvedValueOnce({
      language: "hindi",
      genres: [],
      actors: [],
      directors: [],
      plot_keywords: "man gets news of future events on his phone",
      mood_tags: [],
      media_types: ["tv"],
      era: null,
      is_generic: false,
    });
    vi.mocked(callGroqWithFallback).mockResolvedValueOnce([]);
    vi.mocked(callGroqBrowserSearch).mockResolvedValueOnce([]);

    const req = {
      body: {
        description:
          "A hindi series about a man who gets news of future events on his phone",
        mode: "ai",
      },
      user: null,
    } as unknown as Request;
    const res = createMockRes();

    await findMovies(req, res as unknown as Response);

    expect(callGroqBrowserSearch).toHaveBeenCalledTimes(1);
    expect(searchTmdbDirect).not.toHaveBeenCalled();
    expect(semanticSearchByQuery).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        mediaType: "tv",
        languages: ["hi"],
      })
    );
    expect(res.headers.get("x-resolved-by")).toBe("none");
    expect(res.payload).toEqual({ movies: [] });
  });

  it("recovers via callGroqBrowserSearch when initial AI pass returns empty", async () => {
    vi.mocked(extractStructuredParams).mockResolvedValueOnce({
      language: "hindi",
      genres: [],
      actors: [],
      directors: [],
      plot_keywords: "man gets news of future events on his phone",
      mood_tags: [],
      media_types: ["tv"],
      era: null,
      is_generic: false,
    });
    vi.mocked(callGroqWithFallback).mockResolvedValueOnce([]);
    vi.mocked(callGroqBrowserSearch).mockResolvedValueOnce([
      { title: "Taaza Khabar", year: "2023", media_type: "tv" },
    ]);
    vi.mocked(fetchEnrichedData).mockResolvedValueOnce({
      id: 203832,
      title: "Taaza Khabar",
      media_type: "tv",
      release_date: "2023-01-05",
      overview: "A caretaker gets future news.",
      poster_path: "/tk.jpg",
      vote_average: 7.5,
      original_language: "hi",
      imdb_rating: null,
      rotten_tomatoes: null,
    });

    const req = {
      body: {
        description:
          "A hindi series about a man who gets news of future events on his phone",
        mode: "ai",
      },
      user: null,
    } as unknown as Request;
    const res = createMockRes();

    await findMovies(req, res as unknown as Response);

    expect(callGroqBrowserSearch).toHaveBeenCalledTimes(1);
    expect(res.headers.get("x-resolved-by")).toBe("ai");
    expect(
      (res.payload as { movies: Array<{ title: string }> }).movies[0].title
    ).toBe("Taaza Khabar");
  });
});

describe("searchController directSearch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not cache empty direct search results", async () => {
    const req = {
      body: { query: "unknown title xyz" },
      user: null,
    } as unknown as Request;
    const res = createMockRes();

    await directSearch(req as any, res as unknown as Response);

    expect(cache.set).not.toHaveBeenCalled();
    expect(res.payload).toEqual({ movies: [], people: [] });
  });

  it("returns cached response on direct search cache hit", async () => {
    const cachedPayload = {
      movies: [{ id: 1100, title: "How I Met Your Mother", media_type: "tv" }],
    };
    vi.mocked(cache.get).mockResolvedValueOnce(cachedPayload);

    const req = {
      body: { query: "how i met your mother" },
      user: null,
    } as unknown as Request;
    const res = createMockRes();

    await directSearch(req as any, res as unknown as Response);

    expect(searchTmdbDirectDetailed).not.toHaveBeenCalled();
    expect(res.headers.get("x-resolved-by")).toBe("cache");
    expect(res.payload).toEqual(cachedPayload);
  });

  it("returns 429 immediately without running fallback searches when extractStructuredParams hits 429", async () => {
    const rateLimitError = Object.assign(new Error("Rate limit exceeded"), {
      status: 429,
    });
    vi.mocked(extractStructuredParams).mockRejectedValueOnce(rateLimitError);

    const req = {
      body: { description: "hindi movie about zombies", mode: "ai" },
      user: null,
    } as unknown as Request;
    const res = createMockRes();

    await findMovies(req, res as unknown as Response);

    expect(res.statusCode).toBe(429);
    expect(callGroqWithFallback).not.toHaveBeenCalled();
    expect(callGroqBrowserSearch).not.toHaveBeenCalled();
    expect(semanticSearchByQuery).not.toHaveBeenCalled();
  });
});

describe("searchController getSimilar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns cached similar results when available", async () => {
    const cached = {
      similar: [{ id: 101, title: "Stree", media_type: "movie" }],
    };
    vi.mocked(cache.get).mockResolvedValueOnce(cached);

    const req = {
      body: { title: "Go Goa Gone", media_type: "movie", year: "2013" },
    } as unknown as Request;
    const res = createMockRes();

    await getSimilar(req, res as unknown as Response);

    expect(callGroqSimilar).not.toHaveBeenCalled();
    expect(res.headers.get("x-cache")).toBe("HIT");
    expect(res.payload).toEqual(cached);
  });

  it("uses native TMDB recommendations by default without spending LLM quota and caches result", async () => {
    vi.mocked(getNativeTmdbRecommendations).mockResolvedValueOnce([
      {
        id: 55,
        title: "Bhool Bhulaiyaa",
        media_type: "movie",
        release_date: "2007-10-12",
        overview: "Horror comedy",
        poster_path: "/bb.jpg",
        vote_average: 7.4,
      },
    ]);

    const req = {
      body: { title: "Go Goa Gone", media_type: "movie", year: "2013" },
    } as unknown as Request;
    const res = createMockRes();

    await getSimilar(req, res as unknown as Response);

    expect(res.statusCode).toBe(200);
    expect(callGroqSimilar).not.toHaveBeenCalled();
    expect(getNativeTmdbRecommendations).toHaveBeenCalledTimes(1);
    expect(cache.set).toHaveBeenCalledWith(
      "similar:movie:go goa gone:2013",
      expect.objectContaining({
        similar: [expect.objectContaining({ title: "Bhool Bhulaiyaa" })],
      }),
      86400
    );
  });
});

describe("query routing heuristics", () => {
  it.each(["Inception", "Dune 2021", "Parasite"])(
    "treats %j as a title",
    (query) => {
      expect(isLikelyTitleQuery(query)).toBe(true);
    }
  );

  it.each([
    "man who forgets everything every day",
    "girl stuck in a time loop",
    "story about a heist",
  ])("treats %j as a description", (query) => {
    expect(isLikelyTitleQuery(query)).toBe(false);
  });

  it("matches plot words as whole words only", () => {
    // "germany" contains "man", "whose" contains "who"
    expect(isLikelyTitleQuery("Germany Year Zero")).toBe(true);
    expect(isGenericBrowsingQuery("aboutface movies")).toBe(true);
  });
});

describe("findMovies title probe", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("routes a title containing plot words to the title fast path", async () => {
    vi.mocked(searchTmdbDirect).mockResolvedValueOnce([
      { id: 1726, title: "Iron Man", media_type: "movie" } as never,
    ]);
    vi.mocked(titleSimilarity).mockReturnValue(1);

    const req = {
      body: { description: "Iron Man", mode: "ai" },
      user: null,
    } as unknown as Request;
    const res = createMockRes();
    await findMovies(req as any, res as unknown as Response);

    expect(res.headers.get("x-resolved-by")).toBe("title");
    expect(callGroqWithFallback).not.toHaveBeenCalled();
    expect(searchTmdbDirect).toHaveBeenCalledTimes(1);
    vi.mocked(titleSimilarity).mockReturnValue(0);
  });
});

describe("findMovies recommend mode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("maps LLM picks back to pool items by index, with reasons", async () => {
    vi.mocked(extractStructuredParams).mockResolvedValueOnce({
      language: null,
      genres: ["comedy"],
      actors: [],
      directors: [],
      plot_keywords: null,
      mood_tags: [],
      media_types: ["movie"],
      era: null,
      is_generic: true,
    });
    const pool = [1, 2, 3].map((id) => ({
      id,
      title: `Comedy ${String.fromCharCode(64 + id)}`,
      media_type: "movie",
      release_date: `${2000 + id}-01-01`,
      overview: "",
      vote_average: 7,
    }));
    vi.mocked(fetchRecommendPool).mockResolvedValue(pool as never);
    vi.mocked(callGroqRecommend).mockResolvedValueOnce([
      { index: 2, reason: "A warm, silly road trip" },
    ]);

    const req = {
      body: { description: "something funny", mode: "recommend" },
      user: null,
    } as unknown as Request;
    const res = createMockRes();
    await findMovies(req as any, res as unknown as Response);

    const movies = (res.payload as { movies: EnrichedMedia[] }).movies;
    expect(res.headers.get("x-resolved-by")).toBe("recommend");
    expect(movies[0]).toMatchObject({
      id: 3,
      match_reason: "A warm, silly road trip",
    });
    expect(movies.map((m) => m.id).sort()).toEqual([1, 2, 3]);
    expect(fetchEnrichedData).not.toHaveBeenCalled();
    vi.mocked(fetchRecommendPool).mockResolvedValue([]);
  });
});

describe("getSimilar by id", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses TMDB recommendations by id and skips the title search", async () => {
    vi.mocked(fetchTmdbRecommendationsById).mockImplementation(
      async (_id, _type, source = "recommendations") =>
        source === "recommendations"
          ? ([
              {
                id: 2,
                title: "Interstellar",
                media_type: "movie",
                release_date: "2014-11-05",
                genres: ["Sci-Fi"],
                original_language: "en",
                vote_count: 30000,
                vote_average: 8.4,
              },
            ] as never)
          : []
    );

    const req = {
      body: {
        id: 27205,
        title: "Inception",
        media_type: "movie",
        genres: ["Science Fiction"],
        original_language: "en",
      },
    } as unknown as Request;
    const res = createMockRes();
    await getSimilar(req as any, res as unknown as Response);

    expect(
      (res.payload as { similar: EnrichedMedia[] }).similar.map((s) => s.id)
    ).toEqual([2]);
    expect(getNativeTmdbRecommendations).not.toHaveBeenCalled();
    expect(callGroqSimilar).not.toHaveBeenCalled();
    expect(cache.set).toHaveBeenCalledWith(
      "similar:v2:movie:27205",
      expect.anything(),
      86_400
    );
    vi.mocked(fetchTmdbRecommendationsById).mockResolvedValue([]);
  });
});
