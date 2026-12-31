import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../cache/index.js", () => ({
  get: vi.fn(async () => undefined),
  set: vi.fn(async () => {}),
  CacheKeys: {
    person: (id: number, role: string) => `person:${id}:${role}`,
    personLookup: (n: string, r: string) => `personLookup:${n}:${r}`,
  },
}));

vi.mock("../utils/http.js", () => ({ fetchWithTimeout: vi.fn() }));

vi.mock("./tmdbService.js", async () => {
  const actual =
    await vi.importActual<typeof import("./tmdbService.js")>(
      "./tmdbService.js"
    );
  return {
    formatBasicTmdbResult: actual.formatBasicTmdbResult,
    titleSimilarity: actual.titleSimilarity,
    fetchTmdb: vi.fn(),
    fetchRatings: vi.fn(async () => ({ imdb: "7.5", rt: "80%" })),
  };
});

import { fetchWithTimeout } from "../utils/http.js";
import { fetchRatings, fetchTmdb } from "./tmdbService.js";
import {
  MAX_RATED_ENTRIES,
  buildFilmography,
  fetchPerson,
  lookupPersonId,
  resolveRole,
} from "./personService.js";

const nolan = {
  id: 525,
  name: "Christopher Nolan",
  known_for_department: "Directing",
  biography: "British-American filmmaker.",
  external_ids: { imdb_id: "nm0634240" },
  combined_credits: {
    cast: [
      {
        id: 900,
        title: "Talk Show",
        media_type: "tv",
        character: "Himself",
        genre_ids: [10767],
        poster_path: null,
      },
    ],
    crew: [
      {
        id: 27205,
        title: "Inception",
        media_type: "movie",
        job: "Director",
        department: "Directing",
        release_date: "2010-07-15",
        vote_count: 30000,
        vote_average: 8.4,
        popularity: 80,
        poster_path: "/i.jpg",
      },
      {
        id: 27205,
        title: "Inception",
        media_type: "movie",
        job: "Screenplay",
        department: "Writing",
        release_date: "2010-07-15",
        poster_path: "/i.jpg",
      },
      {
        id: 1,
        title: "Untitled Project",
        media_type: "movie",
        job: "Director",
        department: "Directing",
        release_date: "",
        poster_path: null,
      },
      {
        id: 155,
        title: "The Dark Knight",
        media_type: "movie",
        job: "Director",
        department: "Directing",
        release_date: "2008-07-16",
        vote_count: 30000,
        vote_average: 8.5,
        popularity: 90,
        poster_path: "/d.jpg",
      },
    ],
  },
};

describe("personService", () => {
  beforeEach(() => {
    vi.mocked(fetchRatings).mockClear();
  });

  it("falls back to the known-for department when the role is unavailable", () => {
    expect(resolveRole(nolan, "producing")).toBe("directing");
    expect(resolveRole(nolan, "writing")).toBe("writing");
    expect(resolveRole(nolan)).toBe("directing");
  });

  it("merges duplicate credits and puts undated titles first", () => {
    const entries = buildFilmography(
      [...nolan.combined_credits.crew],
      "directing",
      nolan.name
    );
    expect(entries.map((e) => e.title)).toEqual([
      "Untitled Project",
      "Inception",
      "The Dark Knight",
    ]);
    expect(entries[1].jobs).toEqual(["Director", "Screenplay"]);
    expect(entries[1].director).toBe("Christopher Nolan");
  });

  it("builds a full person response and excludes self appearances", async () => {
    vi.mocked(fetchWithTimeout).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => nolan,
    } as never);

    const person = await fetchPerson(525, "directing");
    expect(person?.person.imdb_id).toBe("nm0634240");
    expect(person?.availableRoles).toEqual(["directing", "writing"]);
    expect(person?.filmography.map((e) => e.id)).toEqual([1, 27205, 155]);
    expect(person?.knownFor[0].title).toBe("The Dark Knight");
    expect(person?.stats).toMatchObject({
      count: 3,
      firstYear: 2008,
      latestYear: 2010,
    });
    // Undated titles are not rated.
    expect(fetchRatings).toHaveBeenCalledTimes(2);

    const acting = await fetchPerson(525, "acting");
    // The only acting credit is a talk-show self appearance, so acting is
    // unavailable and the role falls back to directing.
    expect(acting?.role).toBe("directing");
  });

  it("caps OMDb lookups", async () => {
    const crew = Array.from({ length: MAX_RATED_ENTRIES + 15 }, (_, i) => ({
      id: i + 10,
      title: `Film ${i}`,
      media_type: "movie",
      job: "Director",
      release_date: "2000-01-01",
      popularity: i,
      poster_path: null,
    }));
    vi.mocked(fetchWithTimeout).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ...nolan, combined_credits: { crew } }),
    } as never);

    await fetchPerson(525, "directing");
    expect(fetchRatings).toHaveBeenCalledTimes(MAX_RATED_ENTRIES);
  });

  it("returns null for an unknown person", async () => {
    vi.mocked(fetchWithTimeout).mockResolvedValue({
      ok: false,
      status: 404,
    } as never);
    expect(await fetchPerson(1)).toBeNull();
  });

  it("looks up a person by name, preferring the requested department", async () => {
    vi.mocked(fetchTmdb).mockResolvedValue({
      results: [
        {
          id: 2,
          name: "Christopher Nolan",
          known_for_department: "Acting",
          popularity: 50,
        },
        {
          id: 525,
          name: "Christopher Nolan",
          known_for_department: "Directing",
          popularity: 10,
        },
        { id: 3, name: "Someone Else", popularity: 99 },
      ],
    } as never);

    expect(await lookupPersonId("Christopher Nolan", "directing")).toBe(525);
  });
});
