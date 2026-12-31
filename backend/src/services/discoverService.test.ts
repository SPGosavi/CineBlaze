import { describe, it, expect, vi, beforeEach } from "vitest";
import { getGenreBySlug, type BrowseFilters } from "@cineblaze/shared";

vi.mock("./tmdbService.js", () => ({
  fetchTmdb: vi.fn(),
  formatBasicTmdbResult: vi.fn((item: { id: number; title?: string }) => ({
    id: item.id,
    title: item.title ?? `T${item.id}`,
    media_type: "movie",
    poster_path: null,
  })),
  enrichWithDeepData: vi.fn(),
}));

import { enrichWithDeepData, fetchTmdb } from "./tmdbService.js";
import { browseGenre, buildDiscoverUrl } from "./discoverService.js";

const action = getGenreBySlug("action")!;
const horror = getGenreBySlug("horror")!;
const anime = getGenreBySlug("anime")!;
const base: BrowseFilters = { type: "movie", sort: "popular", page: 1 };

function params(url: string | null) {
  expect(url).not.toBeNull();
  return new URL(url!).searchParams;
}

describe("buildDiscoverUrl", () => {
  it("uses movie or tv genre ids and pipes them", () => {
    expect(params(buildDiscoverUrl(action, base, 1)).get("with_genres")).toBe(
      "28"
    );
    const tv = buildDiscoverUrl(action, { ...base, type: "tv" }, 1)!;
    expect(tv).toContain("/discover/tv?");
    expect(params(tv).get("with_genres")).toBe("10759");
  });

  it("returns null when the genre has no ids for the media type", () => {
    expect(buildDiscoverUrl(horror, { ...base, type: "tv" }, 1)).toBeNull();
  });

  it("adds keyword filters for anime", () => {
    expect(params(buildDiscoverUrl(anime, base, 1)).get("with_keywords")).toBe(
      "210024"
    );
  });

  it.each([
    ["popular", "popularity.desc", "10"],
    ["top_rated", "vote_average.desc", "300"],
    ["newest", "primary_release_date.desc", "10"],
    ["oldest", "primary_release_date.asc", "10"],
  ] as const)("maps sort %s", (sort, sortBy, votes) => {
    const p = params(buildDiscoverUrl(action, { ...base, sort }, 1));
    expect(p.get("sort_by")).toBe(sortBy);
    expect(p.get("vote_count.gte")).toBe(votes);
  });

  it("caps newest at today", () => {
    const p = params(
      buildDiscoverUrl(action, { ...base, sort: "newest" }, 1, "2026-12-31")
    );
    expect(p.get("primary_release_date.lte")).toBe("2026-12-31");
  });

  it("maps decades for movies and tv", () => {
    const p = params(buildDiscoverUrl(action, { ...base, decade: "2010s" }, 1));
    expect(p.get("primary_release_date.gte")).toBe("2010-01-01");
    expect(p.get("primary_release_date.lte")).toBe("2019-12-31");

    const tv = params(
      buildDiscoverUrl(action, { ...base, type: "tv", decade: "older" }, 1)
    );
    expect(tv.get("first_air_date.gte")).toBeNull();
    expect(tv.get("first_air_date.lte")).toBe("1969-12-31");
  });

  it("maps language, TMDB rating and page", () => {
    const p = params(
      buildDiscoverUrl(action, { ...base, lang: "hi", minTmdb: 7 }, 3)
    );
    expect(p.get("with_original_language")).toBe("hi");
    expect(p.get("vote_average.gte")).toBe("7");
    expect(p.get("vote_count.gte")).toBe("50");
    expect(p.get("page")).toBe("3");
  });
});

describe("browseGenre", () => {
  const fetchMock = vi.mocked(fetchTmdb);
  const enrichMock = vi.mocked(enrichWithDeepData);

  beforeEach(() => {
    fetchMock.mockReset();
    enrichMock.mockReset();
  });

  it("returns one TMDB page with totals when no post-filter is active", async () => {
    fetchMock.mockResolvedValue({
      results: Array.from({ length: 20 }, (_, i) => ({
        id: i + 1,
        poster_path: null,
      })),
      total_pages: 5,
      total_results: 100,
    });
    enrichMock.mockImplementation(async (items) =>
      items.map((i) => ({ ...i, imdb_rating: null, rotten_tomatoes: null }))
    );

    const res = await browseGenre(action, base);
    expect(res.results).toHaveLength(20);
    expect(res.nextPage).toBe(2);
    expect(res.totalResults).toBe(100);
    expect(enrichMock).toHaveBeenCalledWith(expect.any(Array), 20, {
      providers: false,
    });
  });

  it("scans pages until the IMDb filter fills a page and drops unrated titles", async () => {
    let page = 0;
    fetchMock.mockImplementation(async () => {
      page++;
      return {
        results: Array.from({ length: 20 }, (_, i) => ({
          id: page * 100 + i,
          poster_path: null,
        })),
        total_pages: 10,
        total_results: 200,
      };
    });
    // Half rated 8.0, a quarter 6.0, a quarter missing.
    enrichMock.mockImplementation(async (items) =>
      items.map((item, i) => ({
        ...item,
        imdb_rating: i % 4 === 3 ? null : i % 4 === 2 ? "6.0" : "8.0",
        rotten_tomatoes: null,
      }))
    );

    const res = await browseGenre(action, { ...base, minImdb: 7 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.results.length).toBe(20);
    expect(res.results.every((r) => r.imdb_rating === "8.0")).toBe(true);
    expect(res.nextPage).toBe(3);
    expect(res.totalResults).toBeNull();
    expect(res.notes[0]).toMatch(/OMDb/);
  });

  it("explains genres that cannot be browsed as series", async () => {
    const res = await browseGenre(horror, { ...base, type: "tv" });
    expect(res.results).toEqual([]);
    expect(res.notes[0]).toMatch(/series/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
