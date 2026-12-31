import { describe, it, expect } from "vitest";
import { eraToDateRange, parseQueryConstraints } from "./queryConstraints.js";

const NOW = new Date("2026-06-01T00:00:00Z");

describe("parseQueryConstraints", () => {
  it.each([
    ["a fun road trip movie, not horror", ["horror"]],
    ["space adventure with no romance", ["romance"]],
    ["fantasy series without anime", ["animation"]],
    ["mystery with nothing scary", ["horror"]],
    ["non-violent crime drama", ["action"]],
  ])("reads exclusions in %j", (query, expected) => {
    expect(parseQueryConstraints(query, NOW).exclude_genres).toEqual(expected);
  });

  it("ignores negations that are not genres", () => {
    expect(
      parseQueryConstraints("no country for old men", NOW).exclude_genres
    ).toEqual([]);
  });

  it.each([
    ["thriller under 2 hours", 120],
    ["comedy less than 90 minutes", 90],
    ["something under an hour", 60],
    ["a short feel good film", 100],
  ])("reads runtime in %j", (query, expected) => {
    expect(parseQueryConstraints(query, NOW).max_runtime).toBe(expected);
  });

  it("does not treat 'short film' as a runtime", () => {
    expect(
      parseQueryConstraints("animated short films", NOW).max_runtime
    ).toBeNull();
  });

  it("reads streaming platforms", () => {
    expect(
      parseQueryConstraints("crime series on netflix or prime video", NOW)
        .providers
    ).toEqual(["prime", "netflix"]);
    expect(
      parseQueryConstraints("disney+ hotstar thriller", NOW).providers
    ).toEqual(["hotstar"]);
  });

  it.each([
    ["sci-fi after 2015", "2016-2026"],
    ["dramas since 2015", "2015-2026"],
    ["westerns before 2000", "1900-1999"],
    ["heist films between 2012 and 2005", "2005-2012"],
    ["horror from the last 5 years", "2021-2026"],
    ["recent korean thrillers", "2023-2026"],
  ])("reads year range in %j", (query, expected) => {
    expect(parseQueryConstraints(query, NOW).yearRange).toBe(expected);
  });

  it("removes consumed phrases from the remaining text", () => {
    const parsed = parseQueryConstraints(
      "heist thriller on netflix, not horror, under 2 hours, after 2015",
      NOW
    );
    expect(parsed.remaining).not.toMatch(/horror|netflix|2015|hours/);
    expect(parsed.remaining).toMatch(/heist thriller/);
  });
});

describe("eraToDateRange", () => {
  it.each([
    ["1990s", "1990-01-01", "1999-12-31"],
    ["90s", "1990-01-01", "1999-12-31"],
    ["2015", "2015-01-01", "2015-12-31"],
    ["2016-2026", "2016-01-01", "2026-12-31"],
    ["early 2000s", "2000-01-01", "2009-12-31"],
  ])("maps %j", (era, gte, lte) => {
    expect(eraToDateRange(era)).toEqual({ gte, lte });
  });

  it("returns null when there is no year", () => {
    expect(eraToDateRange(null)).toBeNull();
    expect(eraToDateRange("golden age")).toBeNull();
  });
});
