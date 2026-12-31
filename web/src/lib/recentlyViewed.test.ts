import { describe, it, expect, beforeEach, vi } from "vitest";
import type { SanitizedMedia } from "@cineblaze/shared";
import { sanitizeMedia } from "./sanitize";
import {
  RECENT_LIMIT,
  RECENT_STORAGE_KEY,
  clearRecent,
  pushRecent,
  readRecent,
  subscribeRecent,
} from "./recentlyViewed";

function media(id: number, extra: Record<string, unknown> = {}) {
  return sanitizeMedia({
    id,
    title: `Title ${id}`,
    media_type: "movie",
    genres: ["Drama", "Crime", "Thriller", "Mystery"],
    cast: ["A", "B"],
    overview: "long overview",
    ...extra,
  }) as SanitizedMedia;
}

describe("recently viewed", () => {
  beforeEach(() => localStorage.clear());

  it("adds to the front, moves repeats and caps the list", () => {
    for (let i = 1; i <= RECENT_LIMIT + 2; i++) pushRecent(media(i));
    pushRecent(media(5));

    const ids = readRecent().map((item) => item.id);
    expect(ids[0]).toBe(5);
    expect(ids).toHaveLength(RECENT_LIMIT);
    expect(ids.filter((id) => id === 5)).toHaveLength(1);
  });

  it("stores only what a poster tile needs", () => {
    pushRecent(media(1));
    const stored = JSON.parse(localStorage.getItem(RECENT_STORAGE_KEY)!);
    expect(stored[0].genres).toHaveLength(3);
    expect(stored[0]).not.toHaveProperty("cast");
    expect(stored[0]).not.toHaveProperty("overview");
  });

  it("keeps the same snapshot until the data changes", () => {
    pushRecent(media(1));
    expect(readRecent()).toBe(readRecent());
  });

  it("ignores corrupt storage and notifies subscribers", () => {
    localStorage.setItem(RECENT_STORAGE_KEY, "{not json");
    expect(readRecent()).toEqual([]);

    const listener = vi.fn();
    const unsubscribe = subscribeRecent(listener);
    pushRecent(media(2));
    clearRecent();
    unsubscribe();
    pushRecent(media(3));
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
