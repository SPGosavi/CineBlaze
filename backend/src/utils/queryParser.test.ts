import { describe, it, expect } from "vitest";
import { splitRefinementQuery, extractContentTokens } from "./queryParser.js";

describe("queryParser", () => {
  describe("splitRefinementQuery", () => {
    it("returns baseQuery unchanged when no refinement delimiter exists", () => {
      expect(
        splitRefinementQuery(
          "A hindi series about a man who gets news of future events on his phone"
        )
      ).toEqual({
        baseQuery:
          "A hindi series about a man who gets news of future events on his phone",
        refinements: [],
      });
    });

    it("separates baseQuery and comma-separated refinements", () => {
      expect(
        splitRefinementQuery(
          "A hindi movie about love; refine with: from the 90s, musical"
        )
      ).toEqual({
        baseQuery: "A hindi movie about love",
        refinements: ["from the 90s", "musical"],
      });
    });
  });

  describe("extractContentTokens", () => {
    it("strips stopwords and keeps meaningful plot nouns", () => {
      const tokens = extractContentTokens(
        "a man receives news of future events on his phone"
      );
      expect(tokens).toEqual(["news", "future", "events", "phone"]);
    });

    it("caps returned tokens to maxTokens", () => {
      const tokens = extractContentTokens(
        "time travel wormhole space astronaut father daughter",
        3
      );
      expect(tokens).toHaveLength(3);
    });
  });
});
