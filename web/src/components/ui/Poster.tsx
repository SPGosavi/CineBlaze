"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import Frame from "./Frame";
import { PLACEHOLDER_IMAGE, TMDB_IMAGE_BASE_URL } from "@/lib/constants";

export interface PosterProps {
  path: string | null;
  alt: string;
  className?: string;
  priority?: boolean;
  sizes?: string;
  hasScrim?: boolean;
  standalone?: boolean;
}

type FallbackStage = "direct" | "proxy" | "placeholder";

/** Normalizes raw TMDB poster paths and rejects sentinel empty strings. */
export function normalizePosterPath(
  path: string | null | undefined
): string | null {
  if (typeof path !== "string") return null;
  const trimmed = path.trim();
  if (!trimmed || trimmed === "null" || trimmed === "undefined") {
    return null;
  }
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:")
  ) {
    return trimmed;
  }
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function isRelativeTmdbPath(normalizedPath: string): boolean {
  return (
    normalizedPath.startsWith("/") &&
    !normalizedPath.startsWith("//") &&
    /^\/[a-zA-Z0-9._-]+\.(?:jpe?g|png|webp)$/i.test(normalizedPath)
  );
}

/**
 * Media poster backed by `next/image` and integrated with Hallmark `Frame`.
 *
 * Loads `w500` posters directly from TMDB's CDN (`unoptimized`) rather than
 * routing dozens of concurrent images per shelf through `/_next/image`. When a
 * direct load fails (e.g. transient TLS reset or ISP throttling), it falls
 * back to the retrying `/api/tmdb-image` route and finally to `PLACEHOLDER_IMAGE`
 * so broken image icons never appear.
 */
export default function Poster({
  path,
  alt,
  className = "",
  priority = false,
  sizes = "(max-width: 768px) 45vw, 200px",
  hasScrim = false,
  standalone = false,
}: PosterProps) {
  const normalizedPath = normalizePosterPath(path);
  const [failure, setFailure] = useState<{
    path: string;
    stage: Exclude<FallbackStage, "direct">;
  } | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const stage: FallbackStage = !normalizedPath
    ? "placeholder"
    : failure?.path === normalizedPath
      ? failure.stage
      : "direct";

  const handleError = useCallback(() => {
    if (!normalizedPath) return;
    setFailure((prev) => {
      const currentStage: FallbackStage =
        prev?.path === normalizedPath ? prev.stage : "direct";

      if (currentStage === "direct" && isRelativeTmdbPath(normalizedPath)) {
        return { path: normalizedPath, stage: "proxy" };
      }
      if (currentStage !== "placeholder") {
        return { path: normalizedPath, stage: "placeholder" };
      }
      return prev;
    });
  }, [normalizedPath]);

  // Recover if the SSR-rendered image failed before React hydrated.
  useEffect(() => {
    const img = imgRef.current;
    if (
      img &&
      img.complete &&
      img.naturalWidth === 0 &&
      Boolean(img.currentSrc) &&
      stage !== "placeholder"
    ) {
      handleError();
    }
  }, [handleError, stage]);

  let src = PLACEHOLDER_IMAGE;
  if (normalizedPath && stage === "direct") {
    src =
      normalizedPath.startsWith("http://") ||
      normalizedPath.startsWith("https://") ||
      normalizedPath.startsWith("data:")
        ? normalizedPath
        : `${TMDB_IMAGE_BASE_URL}${normalizedPath}`;
  } else if (normalizedPath && stage === "proxy") {
    src = `/api/tmdb-image?path=${encodeURIComponent(normalizedPath)}`;
  }

  const image = (
    <Image
      ref={imgRef}
      src={src}
      alt={alt}
      fill
      sizes={sizes}
      priority={priority}
      unoptimized
      onError={handleError}
      className={`object-cover ${className}`}
    />
  );

  if (standalone) {
    return (
      <Frame aspectRatio="poster" hasScrim={hasScrim} className={className}>
        {image}
      </Frame>
    );
  }

  return image;
}
