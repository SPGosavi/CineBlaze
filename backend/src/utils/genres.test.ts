import { describe, it, expect } from "vitest";
import {
  GENRES,
  genreMediaTypes,
  genreSlugFromName,
  getGenreBySlug,
} from "@cineblaze/shared";

describe("shared genre registry", () => {
  it("has unique slugs", () => {
    const slugs = GENRES.map((g) => g.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("makes every genre browsable as at least one media type", () => {
    for (const genre of GENRES) {
      expect(genreMediaTypes(genre).length).toBeGreaterThan(0);
    }
  });

  it.each([
    ["Science Fiction", "science-fiction"],
    ["Sci-Fi", "science-fiction"],
    ["Sci-Fi & Fantasy", "science-fiction"],
    ["Action & Adventure", "action"],
    ["War & Politics", "war"],
    ["  Drama ", "drama"],
    ["anime", "anime"],
  ])("maps %s to %s", (name, slug) => {
    expect(genreSlugFromName(name)).toBe(slug);
  });

  it("returns null for unknown or empty names", () => {
    expect(genreSlugFromName("Telenovela")).toBeNull();
    expect(genreSlugFromName("")).toBeNull();
  });

  it("round-trips every alias to its own genre", () => {
    for (const genre of GENRES) {
      expect(getGenreBySlug(genre.slug)).toBe(genre);
    }
  });

  it("marks TV-less genres as film-only", () => {
    expect(genreMediaTypes(getGenreBySlug("horror")!)).toEqual(["movie"]);
    expect(genreMediaTypes(getGenreBySlug("kids")!)).toEqual(["tv"]);
  });
});
