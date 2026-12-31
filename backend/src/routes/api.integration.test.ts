import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";

// Mock external services before app import
vi.mock("../cache/index.js", () => ({
  cacheBackend: vi.fn(() => "memory"),
  ping: vi.fn(async () => true),
  remember: vi.fn(
    async (_key: string, _ttl: number, produce: () => Promise<unknown>) => ({
      value: await produce(),
      hit: false,
      stale: false,
    })
  ),
  get: vi.fn(async () => null),
  set: vi.fn(async () => {}),
  CacheKeys: {
    trending: (shelf: string) => `trending:${shelf}`,
    trendingPrefix: "trending:",
    search: (mode: string, description: string) =>
      `search:${mode}:${description.toLowerCase().trim()}`,
    searchPrefix: "search:",
    directSearch: (query: string) =>
      `directSearch:${query.toLowerCase().trim()}`,
    details: (type: string, id: number) => `details:${type}:${id}`,
    detailsByTitle: (title: string, year?: string, mediaType?: string) =>
      `details:title:${title}:${year ?? ""}:${mediaType ?? ""}`,
    detailsPrefix: "details:",
    ratings: () => `ratings:test`,
    similar: (type: string, title: string, year?: string) =>
      `similar:${type}:${title.toLowerCase().trim()}:${year ?? ""}`,
    similarById: (type: string, id: number) => `similar:v2:${type}:${id}`,
    nowPlaying: (regions: string) => `nowPlaying:${regions}`,
    browse: (slug: string, f: object) => `browse:${slug}:${JSON.stringify(f)}`,
    person: (id: number, role: string) => `person:${id}:${role}`,
    personLookup: (name: string, role: string) =>
      `personLookup:${name}:${role}`,
    personDetect: (candidate: string) => `personDetect:${candidate}`,
    suggest: (q: string) => `suggest:${q}`,
  },
}));

vi.mock("../db/index.js", () => ({
  isDatabaseEnabled: vi.fn(() => false),
  pingDatabase: vi.fn(async () => false),
}));

vi.mock("../services/tmdbService.js", () => ({
  fetchTmdb: vi.fn(async () => ({
    results: [
      {
        id: 101,
        title: "Global Trending Title",
        media_type: "movie",
        release_date: "2024-01-01",
        overview: "Trending overview",
        poster_path: "/trending.jpg",
      },
    ],
  })),
  formatBasicTmdbResult: vi.fn((item: Record<string, unknown>) => ({
    id: item.id ?? 101,
    title: item.title ?? "Global Trending Title",
    media_type: item.media_type ?? "movie",
    release_date: item.release_date ?? "2024-01-01",
    overview: item.overview ?? "Trending overview",
    poster_path: item.poster_path ?? "/trending.jpg",
  })),
  fetchEnrichedDataById: vi.fn(async () => ({
    runtime: 120,
    director: "Christopher Nolan",
    genres: ["Sci-Fi", "Drama"],
  })),
  fetchEnrichedData: vi.fn(
    async (title: string, year: string, mediaType: string) => ({
      id: 101,
      title: title || "Inception",
      release_date: year ? `${year}-01-01` : "2010-07-16",
      media_type: mediaType || "movie",
      overview: "A dream within a dream.",
      poster_path: "/inception.jpg",
    })
  ),
  searchTmdbDirect: vi.fn(async () => []),
  fetchFullDetailsById: vi.fn(async (id: number, mediaType: string) => ({
    id,
    media_type: mediaType,
    title: "Inception",
    overview:
      "A thief who steals corporate secrets through dream-sharing technology.",
    release_date: "2010-07-16",
    runtime: 148,
    genres: ["Action", "Sci-Fi", "Adventure"],
    director: "Christopher Nolan",
  })),
  fetchRatings: vi.fn(async () => ({
    imdb: 8.8,
    rt: 87,
  })),
  fetchRecommendPool: vi.fn(async () => []),
  enrichWithDeepData: vi.fn(async (items: unknown[]) => items),
  titleSimilarity: vi.fn(() => 1),
  splitTrailingYear: vi.fn((text: string) => ({ text, year: null })),
  fetchTmdbRecommendationsById: vi.fn(async () => []),
  resolveKeywordIds: vi.fn(async () => []),
  normalizeTitle: (value: string) => value.toLowerCase(),
  searchTmdbDirectDetailed: vi.fn(async () => ({
    results: [],
    people: [],
    hasTitleMatch: false,
  })),
  fetchSuggestions: vi.fn(async (q: string) => [
    {
      kind: "title",
      id: 27205,
      media_type: "movie",
      title: `Inception (${q})`,
      year: "2010",
      poster_path: null,
    },
  ]),
  fetchWatchProviders: vi.fn(async () => ({})),
}));

vi.mock("../services/aiService.js", () => ({
  callGroqWithFallback: vi.fn(async () => [
    { title: "Inception", year: "2010", reason: "Dream sci-fi thriller" },
  ]),
  callGroqBrowserSearch: vi.fn(async () => []),
  callGroqSimilar: vi.fn(async () => []),
  extractKeywords: vi.fn(async () => ["dreams", "sci-fi"]),
  extractStructuredParams: vi.fn(async () => ({
    is_generic: false,
    plot_keywords: "dreams",
  })),
  callGroqRecommend: vi.fn(async () => []),
}));

vi.mock("../services/embeddingService.js", () => ({
  semanticSearchByQuery: vi.fn(async () => []),
  indexMediaEmbeddings: vi.fn(async () => {}),
}));

vi.mock("../services/rankingService.js", () => ({
  applyClickFeedbackPriors: vi.fn(async (items: unknown[]) => items),
}));

vi.mock("../db/repositories.js", () => ({
  recordSearch: vi.fn(async () => {}),
  recordSearchSelection: vi.fn(async () => {}),
  recordWatchEvent: vi.fn(async () => {}),
}));

import { app } from "../app.js";
import { INTERNAL_API_KEY } from "../config.js";

function withAuth(req: request.Test): request.Test {
  return INTERNAL_API_KEY ? req.set("x-api-key", INTERNAL_API_KEY) : req;
}

describe("API Integration Tests (6B.4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("GET /api/health", () => {
    it("returns 200 with dependency statuses", async () => {
      const res = await request(app).get("/api/health");

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("ok");
      expect(res.body.dependencies).toBeDefined();
      expect(res.body.dependencies.cache.status).toBe("ok");
    });
  });

  describe("GET /api/trending/global", () => {
    it("returns shaped response", async () => {
      const res = await withAuth(request(app).get("/api/trending/global"));

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty("results");
      expect(Array.isArray(res.body.results)).toBe(true);
      expect(res.body.results.length).toBeGreaterThan(0);
      expect(res.body.results[0]).toHaveProperty("id");
      expect(res.body.results[0]).toHaveProperty("title");
    });

    it("marks movies that TMDB lists as now playing", async () => {
      const res = await withAuth(request(app).get("/api/trending/all"));

      expect(res.status).toBe(200);
      // The mocked fetchTmdb returns movie 101 for every list, including
      // /movie/now_playing, so the trending copy of 101 is in theatres.
      expect(res.body.results[0]).toMatchObject({
        id: 101,
        in_theaters: true,
      });
    });
  });

  describe("GET /api/trending/anime", () => {
    it("queries TMDB with the anime keyword", async () => {
      const { fetchTmdb } = await import("../services/tmdbService.js");
      const res = await withAuth(request(app).get("/api/trending/anime"));

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.results)).toBe(true);
      const urls = vi.mocked(fetchTmdb).mock.calls.map(([url]) => url);
      expect(urls.some((u) => u.includes("discover/tv"))).toBe(true);
      expect(urls.every((u) => u.includes("with_keywords=210024"))).toBe(true);
    });
  });

  describe("POST /api/find-movies", () => {
    it("rejects without API key when key is configured", async () => {
      if (!INTERNAL_API_KEY) {
        return;
      }

      const res = await request(app)
        .post("/api/find-movies")
        .send({ description: "mind bending space movies" });

      expect(res.status).toBe(401);
      expect(res.body.error).toBe("Unauthorized");
    });

    it("validates body with Zod and rejects invalid body", async () => {
      const res = await withAuth(
        request(app).post("/api/find-movies").send({ description: "" })
      );

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid request");
      expect(res.body.issues).toBeDefined();
    });

    it("returns results when given valid body", async () => {
      const res = await withAuth(
        request(app).post("/api/find-movies").send({
          description: "space exploration with black holes",
          mode: "ai",
        })
      );

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty("movies");
      expect(Array.isArray(res.body.movies)).toBe(true);
      expect(res.body.movies.length).toBeGreaterThan(0);
    });
  });

  describe("GET /api/media/:mediaType/:id", () => {
    it("returns 400 for invalid mediaType or id", async () => {
      const resInvalidType = await withAuth(
        request(app).get("/api/media/book/123")
      );
      expect(resInvalidType.status).toBe(400);

      const resInvalidId = await withAuth(
        request(app).get("/api/media/movie/not-a-number")
      );
      expect(resInvalidId.status).toBe(400);
    });

    it("returns detail for valid mediaType and id", async () => {
      const res = await withAuth(request(app).get("/api/media/movie/550"));

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty("id", 550);
      expect(res.body).toHaveProperty("media_type", "movie");
      expect(res.body).toHaveProperty("title", "Inception");
    });
  });

  describe("GET /api/browse/genre/:slug", () => {
    it("404s for an unknown genre", async () => {
      const res = await withAuth(
        request(app).get("/api/browse/genre/telenovela")
      );
      expect(res.status).toBe(404);
    });

    it("400s for invalid filters", async () => {
      const res = await withAuth(
        request(app).get("/api/browse/genre/action?decade=1880s")
      );
      expect(res.status).toBe(400);
    });

    it("returns a browse page with coerced filters", async () => {
      const res = await withAuth(
        request(app).get(
          "/api/browse/genre/science-fiction?type=movie&sort=top_rated&tmdb=7&page=2"
        )
      );
      expect(res.status).toBe(200);
      expect(res.body.genre.slug).toBe("science-fiction");
      expect(res.body.filters).toMatchObject({
        type: "movie",
        sort: "top_rated",
        minTmdb: 7,
        page: 2,
      });
      expect(Array.isArray(res.body.results)).toBe(true);
    });
  });

  describe("GET /api/person", () => {
    it("rejects a lookup without a name", async () => {
      const res = await withAuth(request(app).get("/api/person/lookup"));
      expect(res.status).toBe(400);
    });

    it("rejects a non-numeric id", async () => {
      const res = await withAuth(request(app).get("/api/person/abc"));
      expect(res.status).toBe(400);
    });

    it("answers 502, not an empty match, when TMDB is down", async () => {
      const { fetchTmdb } = await import("../services/tmdbService.js");
      vi.mocked(fetchTmdb).mockRejectedValueOnce(new Error("TMDB Error: 401"));
      const res = await withAuth(
        request(app).get("/api/person/lookup?name=Christopher%20Nolan")
      );
      expect(res.status).toBe(502);
    });
  });

  describe("GET /api/suggest", () => {
    it("rejects a one-character query", async () => {
      const res = await withAuth(request(app).get("/api/suggest?q=a"));
      expect(res.status).toBe(400);
    });

    it("returns suggestions", async () => {
      const res = await withAuth(request(app).get("/api/suggest?q=incep"));
      expect(res.status).toBe(200);
      expect(res.body.suggestions[0]).toMatchObject({
        kind: "title",
        id: 27205,
      });
    });
  });

  describe("POST /api/vitals", () => {
    it("validates and accepts Web Vitals metric payload", async () => {
      const res = await withAuth(
        request(app).post("/api/vitals").send({
          name: "LCP",
          value: 1250,
          rating: "good",
          delta: 1250,
          id: "v3-12345",
        })
      );

      expect(res.status).toBe(204);
    });

    it("rejects invalid Web Vitals metric payload", async () => {
      const res = await withAuth(
        request(app).post("/api/vitals").send({
          name: "INVALID_METRIC",
          value: "not-a-number",
        })
      );

      expect(res.status).toBe(400);
    });
  });
});
