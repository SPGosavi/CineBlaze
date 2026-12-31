import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => "/genre/action",
}));

import BrowseFilters from "./BrowseFilters";

describe("BrowseFilters", () => {
  it("writes the chosen decade to the URL and resets the page", async () => {
    render(
      <BrowseFilters
        filters={{ type: "movie", sort: "popular", page: 3 }}
        availableTypes={["movie", "tv"]}
        genreLabel="Action"
      />
    );

    await userEvent.click(screen.getByRole("radio", { name: "2010s" }));
    expect(replace).toHaveBeenCalledWith("/genre/action?decade=2010s", {
      scroll: false,
    });
  });

  it("writes the chosen language from the custom dropdown", async () => {
    replace.mockClear();
    render(
      <BrowseFilters
        filters={{ type: "movie", sort: "popular", page: 1 }}
        availableTypes={["movie", "tv"]}
        genreLabel="Action"
      />
    );

    await userEvent.click(screen.getByText("Language & ratings"));
    await userEvent.click(
      screen.getByRole("button", { name: /language any language/i })
    );
    await userEvent.click(screen.getByRole("option", { name: "Japanese" }));
    expect(replace).toHaveBeenCalledWith("/genre/action?lang=ja", {
      scroll: false,
    });
  });

  it("disables media types the genre does not support", () => {
    render(
      <BrowseFilters
        filters={{ type: "movie", sort: "popular", page: 1 }}
        availableTypes={["movie"]}
        genreLabel="Horror"
      />
    );
    expect(screen.getByRole("radio", { name: "Series" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Films" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });

  it("clears filters but keeps type and sort", async () => {
    replace.mockClear();
    render(
      <BrowseFilters
        filters={{
          type: "tv",
          sort: "newest",
          decade: "1990s",
          minImdb: 8,
          page: 2,
        }}
        availableTypes={["movie", "tv"]}
        genreLabel="Drama"
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Clear filters" })
    );
    expect(replace).toHaveBeenCalledWith("/genre/action?type=tv&sort=newest", {
      scroll: false,
    });
  });
});
