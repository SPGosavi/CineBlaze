import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../config.js", () => ({
  REDIS_URL: null,
  REDIS_CA_CERT: null,
  LOG_LEVEL: "silent",
  IS_PRODUCTION: false,
}));

import * as cache from "./index.js";

describe("cache.remember singleflight", () => {
  beforeEach(async () => {
    await cache.del("singleflight:test");
  });

  it("deduplicates concurrent cache misses for the same key", async () => {
    let calls = 0;
    const produce = vi.fn(async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 25));
      return { results: ["a", "b"] };
    });

    const [r1, r2, r3] = await Promise.all([
      cache.remember("singleflight:test", 60, produce),
      cache.remember("singleflight:test", 60, produce),
      cache.remember("singleflight:test", 60, produce),
    ]);

    expect(calls).toBe(1);
    expect(r1.value).toEqual({ results: ["a", "b"] });
    expect(r2.value).toEqual({ results: ["a", "b"] });
    expect(r3.value).toEqual({ results: ["a", "b"] });
    expect([r1.hit, r2.hit, r3.hit].filter((h) => !h)).toHaveLength(1);
  });
});
