import { describe, it, expect, vi } from "vitest";

vi.mock("../cache/index.js", () => ({
  get: vi.fn(async () => undefined),
  set: vi.fn(async () => {}),
  CacheKeys: {},
}));

import type { BasicTmdbResult } from "../types/index.js";
import {
  diversify,
  eventWeight,
  franchiseKey,
  lexicalPreRank,
  scoreSimilarCandidates,
  seedTitles,
  seenKeys,
  weightedPrimaryType,
  weightedTopGenres,
  type HistoryEvent,
} from "./recommendService.js";

function item(
  id: number,
  title: string,
  extra: Partial<BasicTmdbResult> = {}
): BasicTmdbResult {
  return {
    id,
    title,
    media_type: "movie",
    release_date: `${2000 + id}-01-01`,
    overview: "",
    poster_path: "/p.jpg",
    vote_average: 7,
    vote_count: 1000,
    genres: [],
    original_language: "en",
    ...extra,
  } as BasicTmdbResult;
}

describe("lexicalPreRank", () => {
  it("lifts titles whose overview shares the request's words", () => {
    const pool = [
      item(1, "Generic Hit", { overview: "A family comedy.", vote_average: 8 }),
      item(2, "The Vault", {
        overview: "A crew plans an elaborate heist inside a casino vault.",
        vote_average: 6.5,
      }),
    ];
    expect(
      lexicalPreRank("clever casino heist", pool).map((p) => p.id)
    ).toEqual([2, 1]);
  });
});

describe("franchiseKey / diversify", () => {
  it("groups sequels and subtitled entries", () => {
    expect(franchiseKey({ title: "Toy Story 3" })).toBe("toy story");
    expect(franchiseKey({ title: "Toy Story: That Time Forgot" })).toBe(
      "toy story"
    );
    expect(franchiseKey({ title: "Rocky IV" })).toBe("rocky");
    expect(franchiseKey({ title: "Heat" })).not.toBe(
      franchiseKey({ title: "Heathers" })
    );
  });

  it("caps each franchise at two entries", () => {
    const list = [
      item(1, "Saw"),
      item(2, "Saw II"),
      item(3, "Saw III"),
      item(4, "Insidious"),
    ];
    expect(diversify(list, 4).map((i) => i.id)).toEqual([1, 2, 4]);
  });

  it("defers same-year repeats instead of dropping them", () => {
    const list = [
      item(1, "A", { release_date: "2019-01-01" }),
      item(2, "B", { release_date: "2019-05-01" }),
      item(3, "C", { release_date: "2020-01-01" }),
    ];
    expect(diversify(list, 3).map((i) => i.id)).toEqual([1, 3, 2]);
  });
});

describe("scoreSimilarCandidates", () => {
  const source = {
    id: 100,
    media_type: "movie" as const,
    genres: ["Science Fiction", "Action"],
    original_language: "en",
  };

  it("puts the collection first in release order and drops the source", () => {
    const result = scoreSimilarCandidates(source, {
      recommendations: [
        item(5, "Rec", { genres: ["Sci-Fi"] }),
        item(100, "Self"),
      ],
      similar: [item(6, "Sim", { vote_count: 10 })],
      collection: [
        item(9, "Part 3", { release_date: "2015-01-01" }),
        item(8, "Part 1", { release_date: "2005-01-01" }),
      ],
    });
    expect(result.map((r) => r.id)).toEqual([8, 9, 5]);
  });

  it("prefers matching genre and language", () => {
    const result = scoreSimilarCandidates(source, {
      recommendations: [
        item(1, "Other", { genres: ["Romance"], original_language: "fr" }),
        item(2, "Close", { genres: ["Sci-Fi", "Action"] }),
      ],
      similar: [],
      collection: [],
    });
    expect(result[0].id).toBe(2);
  });
});

describe("For You weighting", () => {
  const now = Date.parse("2026-06-30T00:00:00Z");
  const daysAgo = (d: number) => new Date(now - d * 86_400_000);

  const history: HistoryEvent[] = [
    {
      tmdbId: 1,
      mediaType: "tv",
      title: "Old Show",
      genres: ["Drama"],
      action: "watched",
      createdAt: daysAgo(120),
    },
    {
      tmdbId: 2,
      mediaType: "movie",
      title: "New Film",
      genres: ["Horror", "__lang:en"],
      action: "watchlisted",
      createdAt: daysAgo(1),
    },
    {
      tmdbId: 3,
      mediaType: "movie",
      title: "Viewed",
      genres: ["Comedy"],
      action: "viewed",
      createdAt: daysAgo(2),
    },
  ];

  it("decays by age and weights by action", () => {
    expect(eventWeight("watched", daysAgo(0), now)).toBeCloseTo(3);
    expect(eventWeight("watched", daysAgo(30), now)).toBeCloseTo(3 / Math.E);
    expect(eventWeight("searched", daysAgo(0), now)).toBe(0.5);
  });

  it("ranks recent genres above old ones and ignores meta tags", () => {
    expect(weightedTopGenres(history, 3, now)).toEqual([
      "Horror",
      "Comedy",
      "Drama",
    ]);
    expect(weightedPrimaryType(history, now)).toBe("movie");
  });

  it("picks recent saved titles as seeds and excludes them", () => {
    expect(seedTitles(history).map((s) => s.tmdbId)).toEqual([2, 1]);
    expect([...seenKeys(history)]).toEqual(["tv:1", "movie:2"]);
  });
});
