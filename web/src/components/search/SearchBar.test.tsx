import { describe, it, expect, vi } from "vitest";
import React, { type ComponentPropsWithoutRef } from "react";
import { render, screen, fireEvent, waitFor } from "@/test-utils/render";

const apiGet = vi.fn();
vi.mock("@/lib/api", () => ({
  default: { get: (...args: unknown[]) => apiGet(...args) },
}));

import SearchBar from "./SearchBar";

// Mock next/form
vi.mock("next/form", () => ({
  __esModule: true,
  default: ({ children, ...props }: ComponentPropsWithoutRef<"form">) => {
    return <form {...props}>{children}</form>;
  },
}));

describe("SearchBar component", () => {
  it("renders search tabs and search input", () => {
    render(<SearchBar defaultQuery="Inception" defaultMode="direct" />);

    expect(screen.getByDisplayValue("Inception")).toBeInTheDocument();
    expect(screen.getByText("Find a title")).toBeInTheDocument();
    expect(screen.getByText("Describe it")).toBeInTheDocument();
    expect(screen.getByText("Recommend me")).toBeInTheDocument();
  });

  it("switches placeholder and hint when mode tab is clicked", () => {
    render(<SearchBar defaultMode="ai" />);

    expect(
      screen.getByPlaceholderText(/A noir detective movie set in 2049/i)
    ).toBeInTheDocument();

    const directTab = screen.getByText("Find a title");
    fireEvent.click(directTab);

    expect(
      screen.getByPlaceholderText(/e\.g\. Inception/i)
    ).toBeInTheDocument();
  });

  it("shows typeahead suggestions in title mode and navigates with the keyboard", async () => {
    apiGet.mockResolvedValue({
      data: {
        suggestions: [
          {
            kind: "title",
            id: 27205,
            media_type: "movie",
            title: "Inception",
            year: "2010",
            poster_path: null,
          },
          {
            kind: "person",
            id: 525,
            name: "Christopher Nolan",
            profile_path: null,
            department: "Directing",
          },
        ],
      },
    });
    render(<SearchBar defaultMode="direct" />);
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: "incep" } });
    const listbox = await screen.findByRole("listbox", {}, { timeout: 2000 });
    expect(apiGet).toHaveBeenCalledWith(
      "/suggest",
      expect.objectContaining({ params: { q: "incep" } })
    );
    expect(listbox).toHaveTextContent("Inception");
    expect(listbox).toHaveTextContent("Christopher Nolan");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute(
      "aria-activedescendant",
      "search-suggestions-1"
    );

    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
    );
  });

  it("does not fetch suggestions in describe mode", async () => {
    apiGet.mockClear();
    render(<SearchBar defaultMode="ai" />);
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "a heist in space" },
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(apiGet).not.toHaveBeenCalled();
  });

  it("focuses the input when '/' is pressed", () => {
    render(<SearchBar defaultMode="ai" />);
    fireEvent.keyDown(document.body, { key: "/" });
    expect(screen.getByRole("searchbox")).toHaveFocus();
  });
});
