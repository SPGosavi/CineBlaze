import { describe, it, expect } from "vitest";
import { sanitizeMedia } from "@/lib/sanitize";
import { filterFilmography, type FilmographyItem } from "./FilmographyGrid";

function entry(
  id: number,
  extra: Record<string, unknown>,
  popularity = 0
): FilmographyItem {
  return {
    item: sanitizeMedia({
      id,
      title: `T${id}`,
      media_type: "movie",
      ...extra,
    })!,
    popularity,
  };
}

const entries = [
  entry(
    1,
    {
      release_date: "2010-07-15",
      vote_average: 8.4,
      imdb_rating: "8.8",
      rotten_tomatoes: "87%",
    },
    50
  ),
  entry(
    2,
    { release_date: "1998-01-01", vote_average: 7.0, imdb_rating: "7.5" },
    10
  ),
  entry(3, { release_date: "", vote_average: 0 }, 5),
  entry(
    4,
    { release_date: "2014-11-05", vote_average: 8.6, media_type: "tv" },
    90
  ),
];

const base = {
  type: "all" as const,
  sort: "newest" as const,
  decade: null,
  ratings: {},
};

describe("filterFilmography", () => {
  it("sorts newest first with announced titles on top", () => {
    expect(filterFilmography(entries, base).map((e) => e.item.id)).toEqual([
      3, 4, 1, 2,
    ]);
  });

  it("sorts oldest, top rated and popular", () => {
    expect(
      filterFilmography(entries, { ...base, sort: "oldest" }).map(
        (e) => e.item.id
      )
    ).toEqual([2, 1, 4, 3]);
    expect(
      filterFilmography(entries, { ...base, sort: "top_rated" })[0].item.id
    ).toBe(4);
    expect(
      filterFilmography(entries, { ...base, sort: "popular" })[0].item.id
    ).toBe(4);
  });

  it("filters by type, decade and each rating source", () => {
    expect(
      filterFilmography(entries, { ...base, type: "tv" }).map((e) => e.item.id)
    ).toEqual([4]);
    expect(
      filterFilmography(entries, { ...base, decade: "1990s" }).map(
        (e) => e.item.id
      )
    ).toEqual([2]);
    expect(
      filterFilmography(entries, { ...base, ratings: { imdb: 8 } }).map(
        (e) => e.item.id
      )
    ).toEqual([1]);
    expect(
      filterFilmography(entries, { ...base, ratings: { rt: 60 } }).map(
        (e) => e.item.id
      )
    ).toEqual([1]);
    expect(
      filterFilmography(entries, { ...base, ratings: { tmdb: 8 } }).map(
        (e) => e.item.id
      )
    ).toEqual([4, 1]);
  });
});
