import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

import { findMovies } from "./server-api";

describe("server-api findMovies", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("uses cache: 'no-store' for AI searches so empty responses are not cached", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ movies: [] }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await findMovies("A hindi series about future news", "ai");

    expect(result).toEqual({ status: "empty" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(init.cache).toBe("no-store");
    expect((init as { next?: unknown }).next).toBeUndefined();
  });
});
