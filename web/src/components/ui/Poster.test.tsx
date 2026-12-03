import React from "react";
import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import Poster, { normalizePosterPath } from "./Poster";
import { PLACEHOLDER_IMAGE, TMDB_IMAGE_BASE_URL } from "@/lib/constants";

describe("normalizePosterPath", () => {
  it("rejects empty and sentinel values", () => {
    expect(normalizePosterPath(null)).toBeNull();
    expect(normalizePosterPath(undefined)).toBeNull();
    expect(normalizePosterPath("")).toBeNull();
    expect(normalizePosterPath("   ")).toBeNull();
    expect(normalizePosterPath("null")).toBeNull();
    expect(normalizePosterPath("undefined")).toBeNull();
  });

  it("prepends leading slash when missing and preserves full URLs", () => {
    expect(normalizePosterPath("abc.jpg")).toBe("/abc.jpg");
    expect(normalizePosterPath("/abc.jpg")).toBe("/abc.jpg");
    expect(normalizePosterPath("https://example.com/poster.jpg")).toBe(
      "https://example.com/poster.jpg"
    );
  });
});

describe("Poster", () => {
  it("loads valid TMDB poster directly without Next.js image optimization", () => {
    render(<Poster path="/office.jpg" alt="The Office poster" />);

    const img = screen.getByAltText("The Office poster");
    expect(img).toHaveAttribute("src", `${TMDB_IMAGE_BASE_URL}/office.jpg`);
  });

  it("renders placeholder immediately for missing or sentinel poster paths", () => {
    const { rerender } = render(<Poster path={null} alt="Missing poster" />);
    expect(screen.getByAltText("Missing poster")).toHaveAttribute(
      "src",
      PLACEHOLDER_IMAGE
    );

    rerender(<Poster path="null" alt="Missing poster" />);
    expect(screen.getByAltText("Missing poster")).toHaveAttribute(
      "src",
      PLACEHOLDER_IMAGE
    );
  });

  it("falls back to /api/tmdb-image then PLACEHOLDER_IMAGE on errors", () => {
    render(<Poster path="/peaky.jpg" alt="Peaky Blinders poster" />);

    const img = screen.getByAltText("Peaky Blinders poster");
    expect(img).toHaveAttribute("src", `${TMDB_IMAGE_BASE_URL}/peaky.jpg`);

    // Direct TMDB CDN load fails -> falls back to server retry proxy
    fireEvent.error(img);
    expect(img).toHaveAttribute("src", "/api/tmdb-image?path=%2Fpeaky.jpg");

    // Proxy also fails -> falls back to inline placeholder
    fireEvent.error(img);
    expect(img).toHaveAttribute("src", PLACEHOLDER_IMAGE);

    // Further errors stay on placeholder without looping
    fireEvent.error(img);
    expect(img).toHaveAttribute("src", PLACEHOLDER_IMAGE);
  });

  it("resets fallback stage when path prop changes", () => {
    const { rerender } = render(<Poster path="/peaky.jpg" alt="Show poster" />);
    const img = screen.getByAltText("Show poster");

    fireEvent.error(img);
    fireEvent.error(img);
    expect(img).toHaveAttribute("src", PLACEHOLDER_IMAGE);

    rerender(<Poster path="/seinfeld.jpg" alt="Show poster" />);
    expect(img).toHaveAttribute("src", `${TMDB_IMAGE_BASE_URL}/seinfeld.jpg`);
  });
});
