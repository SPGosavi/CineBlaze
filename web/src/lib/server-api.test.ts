import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("server-only", () => ({}));

import { findMovies, getTrending } from "./server-api";
import {
  TRENDING_REQUEST_TIMEOUT,
  TRENDING_REVALIDATE_SECONDS,
} from "./constants";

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

describe("server-api getTrending", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("revalidates via the Data Cache and aborts after TRENDING_REQUEST_TIMEOUT", async () => {
    let seenInit: (RequestInit & { next?: { revalidate?: number } }) | undefined;
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit & { next?: { revalidate?: number } }) => {
        seenInit = init;
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      }
    );
    vi.stubGlobal("fetch", fetchMock);

    const promise = getTrending("all");
    await vi.advanceTimersByTimeAsync(TRENDING_REQUEST_TIMEOUT);
    const result = await promise;

    expect(seenInit?.next?.revalidate).toBe(TRENDING_REVALIDATE_SECONDS);
    expect(result).toEqual({
      status: "failed",
      reason: `Upstream did not respond within ${TRENDING_REQUEST_TIMEOUT}ms`,
    });
  });
});
