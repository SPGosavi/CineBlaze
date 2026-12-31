import { describe, it, expect } from "vitest";
import {
  hasActiveFilters,
  parseBrowseSearchParams,
  toQueryString,
} from "./browse";

describe("browse filter URL helpers", () => {
  it("defaults everything for an empty URL", () => {
    expect(parseBrowseSearchParams({})).toEqual({
      type: "movie",
      sort: "popular",
      page: 1,
    });
  });

  it("parses every supported filter", () => {
    expect(
      parseBrowseSearchParams({
        type: "tv",
        sort: "top_rated",
        decade: "2010s",
        lang: "hi",
        tmdb: "7",
        imdb: "7.5",
        rt: "75",
        page: "3",
      })
    ).toEqual({
      type: "tv",
      sort: "top_rated",
      decade: "2010s",
      lang: "hi",
      minTmdb: 7,
      minImdb: 7.5,
      minRt: 75,
      page: 3,
    });
  });

  it("falls back to defaults for invalid values instead of throwing", () => {
    expect(
      parseBrowseSearchParams({
        type: "book",
        sort: "random",
        decade: "1880s",
        lang: "english",
        tmdb: "11",
        rt: "-4",
        page: "999",
      })
    ).toEqual({ type: "movie", sort: "popular", page: 1 });
  });

  it("takes the first value of repeated params", () => {
    expect(parseBrowseSearchParams({ type: ["tv", "movie"] }).type).toBe("tv");
  });

  it("omits defaults when serialising and round-trips", () => {
    expect(toQueryString({ type: "movie", sort: "popular", page: 1 })).toBe("");
    const filters = parseBrowseSearchParams({
      type: "tv",
      decade: "1990s",
      imdb: "8",
      page: "2",
    });
    const query = toQueryString(filters);
    expect(query).toBe("type=tv&decade=1990s&imdb=8&page=2");
    expect(
      parseBrowseSearchParams(Object.fromEntries(new URLSearchParams(query)))
    ).toEqual(filters);
  });

  it("can include defaults for the API", () => {
    expect(
      toQueryString(
        { type: "movie", sort: "popular", page: 1 },
        { includeDefaults: true }
      )
    ).toBe("type=movie&sort=popular&page=1");
  });

  it("detects active filters", () => {
    expect(hasActiveFilters({ type: "tv", sort: "newest", page: 4 })).toBe(
      false
    );
    expect(
      hasActiveFilters({ type: "movie", sort: "popular", page: 1, minRt: 60 })
    ).toBe(true);
  });
});
