import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../cache/index.js", () => ({
  get: vi.fn(async () => undefined),
  set: vi.fn(async () => {}),
  CacheKeys: {
    ratings: (title: string, year?: string) => `ratings:${title}:${year ?? ""}`,
  },
}));

vi.mock("./justWatchService.js", () => ({
  fetchCombinedJustWatchOffers: vi.fn(async () => []),
  resolveDirectProviderLink: vi.fn(() => undefined),
}));

vi.mock("../utils/http.js", async () => {
  const actual =
    await vi.importActual<typeof import("../utils/http.js")>(
      "../utils/http.js"
    );
  return {
    ...actual,
    fetchWithTimeout: vi.fn(),
  };
});

import { fetchWithTimeout } from "../utils/http.js";
import {
  fetchEnrichedData,
  isReasonableTitleMatch,
  searchTmdbDirect,
} from "./tmdbService.js";

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    headers: { get: () => null },
    json: async () => body,
  } as any;
}

describe("tmdbService language and title matching", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects loose partial matches like 'Future' -> 'The Future Of' while allowing subtitle matches", () => {
    expect(
      isReasonableTitleMatch("Future", {
        id: 203688,
        name: "The Future Of",
        poster_path: null,
      })
    ).toBe(false);

    expect(
      isReasonableTitleMatch("Pushpa", {
        id: 690957,
        title: "Pushpa: The Rise",
        poster_path: null,
      })
    ).toBe(true);

    expect(
      isReasonableTitleMatch("Taaza Khabar", {
        id: 203832,
        name: "Taaza Khabar",
        poster_path: null,
      })
    ).toBe(true);
  });

  it("rejects English TMDB candidates when expectedLanguages requires Hindi", async () => {
    vi.mocked(fetchWithTimeout).mockImplementation(async (url: string) => {
      if (url.includes("/search/tv")) {
        return jsonResponse({
          results: [
            {
              id: 203688,
              name: "The Future Of",
              first_air_date: "2022-06-21",
              original_language: "en",
              overview: "Docuseries about emerging tech trends.",
              poster_path: "/future.jpg",
              vote_average: 5.2,
            },
          ],
        });
      }
      return jsonResponse({ results: [] });
    });

    const result = await fetchEnrichedData(
      "Future",
      "2022",
      "tv",
      ["hi"],
      true
    );
    expect(result).toBeNull();
  });

  it("resolves matching Hindi TV series when present on TMDB", async () => {
    vi.mocked(fetchWithTimeout).mockImplementation(async (url: string) => {
      if (url.includes("/search/tv")) {
        return jsonResponse({
          results: [
            {
              id: 203832,
              name: "Taaza Khabar",
              original_name: "Taaza Khabar",
              first_air_date: "2023-01-05",
              original_language: "hi",
              overview: "A caretaker's life changes.",
              poster_path: "/tk.jpg",
              vote_average: 7.5,
            },
          ],
        });
      }
      if (url.includes("/tv/203832/watch/providers")) {
        return jsonResponse({ results: {} });
      }
      if (url.includes("/tv/203832")) {
        return jsonResponse({
          id: 203832,
          name: "Taaza Khabar",
          genres: [{ id: 18, name: "Drama" }],
          created_by: [{ name: "Himank Gaur" }],
          credits: { cast: [{ name: "Bhuvan Bam" }], crew: [] },
          number_of_seasons: 2,
        });
      }
      if (url.includes("omdbapi.com")) {
        return jsonResponse({ Response: "False" });
      }
      if (url.includes("cinemeta")) {
        return jsonResponse({ metas: [] });
      }
      return jsonResponse({});
    });

    const result = await fetchEnrichedData(
      "Taaza Khabar",
      "2023",
      "tv",
      ["hi"],
      true
    );
    expect(result).not.toBeNull();
    expect(result?.title).toBe("Taaza Khabar");
    expect(result?.original_language).toBe("hi");
  });
});

describe("searchTmdbDirect case-insensitivity and spelling relaxation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("retries with Title Case when lowercase direct search returns empty", async () => {
    vi.mocked(fetchWithTimeout).mockImplementation(async (url: string) => {
      const queryParam = new URL(url).searchParams.get("query");
      if (queryParam === "How I Met Your Mother") {
        return jsonResponse({
          results: [
            {
              id: 1100,
              media_type: "tv",
              name: "How I Met Your Mother",
              first_air_date: "2005-09-19",
              original_language: "en",
              overview: "A father recounts to his children...",
              poster_path: "/himym.jpg",
              vote_average: 8.2,
            },
          ],
        });
      }
      return jsonResponse({ results: [] });
    });

    const results = await searchTmdbDirect("how i met your mother");
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe("How I Met Your Mother");
  });

  it("relaxes multi-word spelling mismatches like 'Taza khabar' -> 'Taaza Khabar'", async () => {
    vi.mocked(fetchWithTimeout).mockImplementation(async (url: string) => {
      const queryParam = new URL(url).searchParams.get("query");
      if (queryParam === "khabar") {
        return jsonResponse({
          results: [
            {
              id: 999,
              media_type: "movie",
              title: "Breaking News",
              release_date: "2010-01-01",
              original_language: "en",
              overview: "Unrelated title",
              poster_path: "/other.jpg",
              vote_average: 6.0,
            },
            {
              id: 203832,
              media_type: "tv",
              name: "Taaza Khabar",
              first_air_date: "2023-01-05",
              original_language: "hi",
              overview: "A caretaker's life changes.",
              poster_path: "/tk.jpg",
              vote_average: 7.5,
            },
          ],
        });
      }
      return jsonResponse({ results: [] });
    });

    const results = await searchTmdbDirect("Taza khabar");
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe(203832);
    expect(results[0].title).toBe("Taaza Khabar");
  });

  it("relaxes single-word spelling mismatches via prefix search", async () => {
    vi.mocked(fetchWithTimeout).mockImplementation(async (url: string) => {
      const queryParam = new URL(url).searchParams.get("query");
      if (queryParam === "Incept") {
        return jsonResponse({
          results: [
            {
              id: 27205,
              media_type: "movie",
              title: "Inception",
              release_date: "2010-07-15",
              original_language: "en",
              overview: "Cobb steals secrets from dreams.",
              poster_path: "/inception.jpg",
              vote_average: 8.4,
            },
          ],
        });
      }
      return jsonResponse({ results: [] });
    });

    const results = await searchTmdbDirect("Incepton");
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe("Inception");
  });
});
