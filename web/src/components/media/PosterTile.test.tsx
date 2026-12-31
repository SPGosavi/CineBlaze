import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { sanitizeMedia } from "@/lib/sanitize";

vi.mock("@/components/media/WatchlistButton", () => ({
  default: () => null,
}));
vi.mock("./WatchlistButton", () => ({ default: () => null }));

import PosterTile from "./PosterTile";

const recent = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);

function item(extra: Record<string, unknown>) {
  return sanitizeMedia({
    id: 7,
    title: "New Release",
    media_type: "movie",
    release_date: recent,
    ...extra,
  })!;
}

describe("PosterTile theatre badge", () => {
  it("shows the badge when the API says the film is in theatres", () => {
    render(<PosterTile item={item({ in_theaters: true })} />);
    expect(screen.getByText("In theatres")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "New Release, in theatres now" })
    ).toBeInTheDocument();
  });

  it("hides the badge when the API says no, despite a recent release", () => {
    render(<PosterTile item={item({ in_theaters: false })} />);
    expect(screen.queryByText("In theatres")).not.toBeInTheDocument();
  });

  it("never badges a series", () => {
    render(<PosterTile item={item({ media_type: "tv", in_theaters: true })} />);
    expect(screen.queryByText("In theatres")).not.toBeInTheDocument();
  });
});
