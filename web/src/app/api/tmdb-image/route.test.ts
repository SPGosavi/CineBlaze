import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "./route";

function makeRequest(query: string): NextRequest {
  return new NextRequest(`http://localhost:3000/api/tmdb-image${query}`);
}

describe("GET /api/tmdb-image", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("rejects missing, invalid, or traversal paths with 400", async () => {
    expect((await GET(makeRequest(""))).status).toBe(400);
    expect((await GET(makeRequest("?path=/../etc/passwd"))).status).toBe(400);
    expect(
      (await GET(makeRequest("?path=https://evil.com/a.jpg"))).status
    ).toBe(400);
    expect((await GET(makeRequest("?path=/poster.svg"))).status).toBe(400);
    expect(
      (await GET(makeRequest("?path=/valid.jpg&size=invalid"))).status
    ).toBe(400);
  });

  it("proxies valid TMDB images with cache headers", async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(bytes, {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      })
    );

    const res = await GET(
      makeRequest("?path=/dg9e5fPRRId8PoBE0F6jl5y85Eu.jpg")
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/jpeg");
    expect(res.headers.get("Cache-Control")).toContain("max-age=86400");
    expect(global.fetch).toHaveBeenCalledWith(
      "https://image.tmdb.org/t/p/w500/dg9e5fPRRId8PoBE0F6jl5y85Eu.jpg",
      expect.objectContaining({ headers: { Accept: "image/*" } })
    );
  });

  it("retries transient upstream errors and succeeds", async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    global.fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(bytes, {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        })
      );

    const res = await GET(makeRequest("?path=/peaky.jpg"));
    expect(res.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  it("returns 404 without retrying on upstream 404", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("Not found", { status: 404 }));

    const res = await GET(makeRequest("?path=/missing.jpg"));
    expect(res.status).toBe(404);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("returns 502 when all retries fail", async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error("ECONNRESET"));

    const res = await GET(makeRequest("?path=/seinfeld.jpg"));
    expect(res.status).toBe(502);
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });
});
