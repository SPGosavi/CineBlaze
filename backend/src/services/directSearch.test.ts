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
  return { ...actual, fetchWithTimeout: vi.fn() };
});

import { fetchWithTimeout } from "../utils/http.js";
import {
  fetchSuggestions,
  normalizeTitle,
  scoreDirectResult,
  searchTmdbDirectDetailed,
  splitTrailingYear,
  titleSimilarity,
} from "./tmdbService.js";

function jsonResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => body,
  } as never;
}

const fetchMock = vi.mocked(fetchWithTimeout);

describe("direct search helpers", () => {
  it("folds accents, punctuation and a leading 'the'", () => {
    expect(normalizeTitle("The Amélie: Story!")).toBe("amelie story");
    expect(titleSimilarity("amelie", "Amélie")).toBe(1);
  });

  it("keeps non-Latin scripts comparable", () => {
    expect(titleSimilarity("दंगल", "दंगल")).toBe(1);
  });

  it("splits a trailing year only when there is a title before it", () => {
    expect(splitTrailingYear("dune 2021")).toEqual({
      text: "dune",
      year: "2021",
    });
    expect(splitTrailingYear("Dune (2021)")).toEqual({
      text: "Dune",
      year: "2021",
    });
    expect(splitTrailingYear("1917")).toEqual({ text: "1917", year: null });
    expect(splitTrailingYear("inception")).toEqual({
      text: "inception",
      year: null,
    });
  });

  it("ranks an exact title above a more popular partial match", () => {
    const exact = {
      id: 1,
      title: "Iron Man",
      media_type: "movie",
      vote_count: 25000,
      popularity: 40,
      poster_path: "/a.jpg",
    };
    const partial = {
      id: 2,
      title: "Iron Man 3",
      media_type: "movie",
      vote_count: 22000,
      popularity: 120,
      poster_path: "/b.jpg",
    };
    expect(scoreDirectResult("iron man", exact)).toBeGreaterThan(
      scoreDirectResult("iron man", partial)
    );
  });

  it("demotes results without a poster", () => {
    const base = {
      id: 1,
      title: "Heat",
      media_type: "movie",
      vote_count: 100,
      popularity: 5,
    };
    expect(
      scoreDirectResult("heat", { ...base, poster_path: "/p.jpg" })
    ).toBeGreaterThan(
      scoreDirectResult("heat", { ...base, poster_path: null })
    );
  });
});

describe("searchTmdbDirectDetailed", () => {
  beforeEach(() => fetchMock.mockReset());

  it("uses year-filtered movie and TV search for 'dune 2021'", async () => {
    fetchMock.mockImplementation(async (...args: unknown[]) =>
      jsonResponse({
        results: String(args[0]).includes("/search/movie")
          ? [
              {
                id: 438631,
                title: "Dune",
                release_date: "2021-09-15",
                vote_count: 12000,
                poster_path: "/d.jpg",
              },
            ]
          : [],
      })
    );

    const res = await searchTmdbDirectDetailed("dune 2021");
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.some((u) => u.includes("primary_release_year=2021"))).toBe(
      true
    );
    expect(urls.some((u) => u.includes("first_air_date_year=2021"))).toBe(true);
    expect(res.results[0]).toMatchObject({ id: 438631, media_type: "movie" });
    expect(res.hasTitleMatch).toBe(true);
  });

  it("re-ranks multi results and returns matching people separately", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        total_pages: 1,
        results: [
          {
            id: 10,
            title: "Nolan's Movie Night",
            media_type: "movie",
            vote_count: 3,
            poster_path: null,
          },
          {
            id: 525,
            name: "Christopher Nolan",
            media_type: "person",
            known_for_department: "Directing",
            popularity: 20,
            profile_path: "/n.jpg",
            known_for: [{ id: 27205, title: "Inception", media_type: "movie" }],
          },
        ],
      })
    );

    const res = await searchTmdbDirectDetailed("christopher nolan");
    expect(res.people[0]).toMatchObject({
      id: 525,
      department: "Directing",
      known_for: ["Inception"],
    });
    expect(res.people[0].similarity).toBe(1);
    expect(res.hasTitleMatch).toBe(false);
    // known_for titles still surface as media results
    expect(res.results.map((r) => r.id)).toContain(27205);
  });
});

describe("fetchSuggestions", () => {
  it("returns ranked titles and matching people", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        results: [
          {
            id: 2,
            title: "Inception: The Cobol Job",
            media_type: "movie",
            vote_count: 50,
            poster_path: "/x.jpg",
          },
          {
            id: 1,
            title: "Inception",
            media_type: "movie",
            release_date: "2010-07-15",
            vote_count: 30000,
            poster_path: "/i.jpg",
          },
          { id: 9, name: "Inceptionist", media_type: "person" },
        ],
      })
    );

    const suggestions = await fetchSuggestions("inception");
    expect(suggestions[0]).toMatchObject({
      kind: "title",
      id: 1,
      year: "2010",
    });
    expect(suggestions.at(-1)).toMatchObject({ kind: "person", id: 9 });
  });
});
