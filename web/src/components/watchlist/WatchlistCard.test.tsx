import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { WatchlistItem } from "@cineblaze/shared";
import WatchlistCard from "./WatchlistCard";

const item = {
  id: 42,
  title: "Ramayana: Rise of a Legend",
  media_type: "movie",
  poster_path: "/poster.jpg",
  vote_average: 7.4,
  status: "watched",
} as unknown as WatchlistItem;

describe("WatchlistCard drag image", () => {
  it("drags a copy of the poster alone, not the live card", () => {
    vi.useFakeTimers();
    const onDragStart = vi.fn();
    const { container } = render(
      <WatchlistCard
        item={item}
        moveTo="want"
        onMove={vi.fn()}
        onDragStart={onDragStart}
        onDropOnCard={vi.fn()}
      />
    );
    const card = container.querySelector<HTMLElement>(
      "[data-watchlist-card-id]"
    )!;
    const setDragImage = vi.fn();
    const dataTransfer = {
      setData: vi.fn(),
      setDragImage,
      effectAllowed: "",
    };

    fireEvent.dragStart(card, { dataTransfer, clientX: 10, clientY: 20 });

    expect(setDragImage).toHaveBeenCalledTimes(1);
    const [ghost] = setDragImage.mock.calls[0];
    expect(ghost).not.toBe(card);
    expect(ghost.querySelectorAll("img")).toHaveLength(1);
    expect(ghost.textContent).toBe("");
    expect(document.body.contains(ghost)).toBe(true);
    expect(onDragStart).toHaveBeenCalledWith(expect.anything(), 42);

    vi.runAllTimers();
    expect(document.body.contains(ghost)).toBe(false);
    expect(screen.getByRole("link", { name: /view ramayana/i })).toBeVisible();
    vi.useRealTimers();
  });
});
