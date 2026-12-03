import { NextRequest, NextResponse } from "next/server";

const ALLOWED_SIZES = new Set(["w500", "w342", "original"]);
const VALID_TMDB_PATH_RE = /^\/[a-zA-Z0-9._-]+\.(?:jpe?g|png|webp)$/i;
const MAX_ATTEMPTS = 3;
const ATTEMPT_TIMEOUT_MS = 5000;
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isValidTmdbPath(path: string | null): path is string {
  return (
    typeof path === "string" &&
    !path.includes("..") &&
    VALID_TMDB_PATH_RE.test(path)
  );
}

/**
 * Resilient fallback proxy for TMDB poster and logo images.
 *
 * `Poster` loads images directly from `image.tmdb.org` first (`unoptimized`),
 * and only falls back here if the browser fails to load directly (for example
 * due to transient TLS resets, ISP throttling, or CDN hiccups). Server-side
 * retries with short backoff recover dropped connections cleanly.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const path = request.nextUrl.searchParams.get("path");
  const size = request.nextUrl.searchParams.get("size") ?? "w500";

  if (!isValidTmdbPath(path)) {
    return NextResponse.json({ error: "Invalid image path" }, { status: 400 });
  }
  if (!ALLOWED_SIZES.has(size)) {
    return NextResponse.json({ error: "Invalid image size" }, { status: 400 });
  }

  const upstreamUrl = `https://image.tmdb.org/t/p/${size}${path}`;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);

    try {
      const response = await fetch(upstreamUrl, {
        signal: controller.signal,
        headers: { Accept: "image/*" },
      });

      if (!response.ok) {
        if (RETRYABLE_STATUSES.has(response.status) && attempt < MAX_ATTEMPTS) {
          await sleep(200 * attempt);
          continue;
        }
        return NextResponse.json(
          { error: "Upstream image unavailable" },
          {
            status: response.status >= 400 && response.status < 500 ? 404 : 502,
          }
        );
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.startsWith("image/")) {
        return NextResponse.json(
          { error: "Invalid upstream image content type" },
          { status: 502 }
        );
      }

      const buffer = await response.arrayBuffer();
      if (buffer.byteLength === 0) {
        if (attempt < MAX_ATTEMPTS) {
          await sleep(200 * attempt);
          continue;
        }
        return NextResponse.json(
          { error: "Empty upstream image" },
          { status: 502 }
        );
      }

      return new NextResponse(buffer, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Cache-Control":
            "public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800",
        },
      });
    } catch {
      if (attempt < MAX_ATTEMPTS) {
        await sleep(200 * attempt);
        continue;
      }
      return NextResponse.json(
        { error: "Failed to fetch upstream image" },
        { status: 502 }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  return NextResponse.json(
    { error: "Failed to fetch upstream image" },
    { status: 502 }
  );
}
