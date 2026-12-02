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
import { fetchEnrichedData, isReasonableTitleMatch } from "./tmdbService.js";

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
