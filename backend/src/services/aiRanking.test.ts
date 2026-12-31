import { describe, it, expect } from "vitest";
import type { EnrichedMedia } from "../types/index.js";
import {
  constraintScore,
  overviewOverlap,
  pickRelatedCandidates,
  rankAiMatches,
} from "./aiRanking.js";

function media(id: number, extra: Partial<EnrichedMedia> = {}): EnrichedMedia {
  return {
    id,
    title: `Title ${id}`,
    media_type: "movie",
    release_date: "2010-01-01",
    overview: "",
    poster_path: "/p.jpg",
    vote_average: 7,
    original_language: "en",
    genres: [],
    imdb_rating: null,
    rotten_tomatoes: null,
    ...extra,
  } as EnrichedMedia;
}

const noConstraints = { params: null, languages: [] };

describe("overviewOverlap", () => {
  it("scores the share of query content words found in the overview", () => {
    expect(
      overviewOverlap(
        "thief steals secrets inside dreams",
        "A thief who steals corporate secrets through dream-sharing."
      )
    ).toBeGreaterThan(0.5);
    expect(
      overviewOverlap("haunted lighthouse", "A comedy about cooking.")
    ).toBe(0);
  });
});

describe("constraintScore", () => {
  it("is 1 without constraints and counts each satisfied one", () => {
    expect(constraintScore(media(1), noConstraints)).toBe(1);

    const params = {
      language: "hindi",
      genres: [],
      actors: [],
      directors: [],
      plot_keywords: null,
      mood_tags: [],
      media_types: ["movie" as const],
      era: "2000s",
      is_generic: false,
      exclude_genres: ["horror"],
      max_runtime: 120,
    };
    const ok = media(2, {
      original_language: "hi",
      release_date: "2004-05-01",
      genres: ["Drama"],
      runtime: 110,
    });
    expect(constraintScore(ok, { params, languages: ["hi"] })).toBe(1);

    const bad = media(3, {
      original_language: "en",
      release_date: "2019-05-01",
      genres: ["Horror"],
      runtime: 150,
    });
    expect(constraintScore(bad, { params, languages: ["hi"] })).toBe(0.2);
  });
});

describe("rankAiMatches", () => {
  it("orders by confidence and stamps reasons", () => {
    const ranked = rankAiMatches(
      "dream heist",
      [
        {
          item: media(1),
          suggestion: { title: "A", year: "", confidence: 0.5 },
        },
        {
          item: media(2),
          suggestion: {
            title: "B",
            year: "",
            confidence: 0.95,
            reason: "Thieves plant an idea in a dream",
          },
        },
      ],
      noConstraints
    );
    expect(ranked.map((r) => r.id)).toEqual([2, 1]);
    expect(ranked[0]).toMatchObject({
      match_kind: "exact",
      match_reason: "Thieves plant an idea in a dream",
    });
  });

  it("drops weak guesses only when a confident match exists", () => {
    const matches = [
      { item: media(1), suggestion: { title: "A", year: "", confidence: 0.9 } },
      { item: media(2), suggestion: { title: "B", year: "", confidence: 0.2 } },
    ];
    expect(rankAiMatches("q", matches, noConstraints).map((r) => r.id)).toEqual(
      [1]
    );
    expect(
      rankAiMatches(
        "q",
        [
          { ...matches[1] },
          { item: media(3), suggestion: { title: "C", year: "" } },
        ],
        noConstraints
      )
    ).toHaveLength(2);
  });

  it("de-duplicates the same title resolved twice", () => {
    const ranked = rankAiMatches(
      "q",
      [
        { item: media(7), suggestion: { title: "A", year: "" } },
        { item: media(7), suggestion: { title: "A (2010)", year: "" } },
      ],
      noConstraints
    );
    expect(ranked).toHaveLength(1);
  });
});

describe("pickRelatedCandidates", () => {
  it("skips shown, low-vote and constraint-breaking titles", () => {
    const shown = [media(1)];
    const picks = pickRelatedCandidates(
      [
        media(1, { vote_count: 500 }),
        media(2, { vote_count: 5 }),
        media(3, { vote_count: 500, original_language: "fr" }),
        media(4, { vote_count: 500 }),
        media(5, { vote_count: 500 }),
      ],
      shown,
      { params: null, languages: ["en"] },
      1
    );
    expect(picks.map((p) => p.id)).toEqual([4]);
  });
});
