import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../cache/index.js", () => ({
  remember: vi.fn(
    async (_key: string, _ttl: number, produce: () => Promise<unknown>) => ({
      value: await produce(),
      hit: false,
      stale: false,
    })
  ),
  CacheKeys: { nowPlaying: (r: string) => `nowPlaying:${r}` },
}));

vi.mock("./tmdbService.js", () => ({
  fetchTmdb: vi.fn(),
}));

import { fetchTmdb } from "./tmdbService.js";
import { getNowPlayingMovieIds, markInTheaters } from "./theatricalService.js";

const fetchTmdbMock = vi.mocked(fetchTmdb);

describe("theatricalService", () => {
  beforeEach(() => {
    fetchTmdbMock.mockReset();
  });

  it("unions now-playing ids across regions and pages", async () => {
    fetchTmdbMock.mockImplementation(async (url: string) => ({
      results: url.includes("region=IN")
        ? [
            { id: 1, poster_path: null },
            { id: 2, poster_path: null },
          ]
        : [
            { id: 2, poster_path: null },
            { id: 3, poster_path: null },
          ],
    }));

    const ids = await getNowPlayingMovieIds();

    expect([...ids].sort()).toEqual([1, 2, 3]);
    const urls = fetchTmdbMock.mock.calls.map(([url]) => url);
    expect(urls.some((u) => u.includes("region=IN"))).toBe(true);
    expect(urls.some((u) => u.includes("region=US"))).toBe(true);
    expect(urls.some((u) => u.includes("page=2"))).toBe(true);
  });

  it("fails open to an empty set when every request fails", async () => {
    fetchTmdbMock.mockRejectedValue(new Error("TMDB down"));
    const ids = await getNowPlayingMovieIds();
    expect(ids.size).toBe(0);
  });

  it("marks movies only", () => {
    const marked = markInTheaters(
      [
        { id: 1, media_type: "movie" as const },
        { id: 2, media_type: "movie" as const },
        { id: 1, media_type: "tv" as const },
      ],
      new Set([1])
    );
    expect(marked[0].in_theaters).toBe(true);
    expect(marked[1].in_theaters).toBe(false);
    expect(marked[2]).not.toHaveProperty("in_theaters");
  });
});
