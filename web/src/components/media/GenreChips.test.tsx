import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import GenreChips from "./GenreChips";
import PersonLinks from "./PersonLinks";

describe("GenreChips", () => {
  it("links known genres with the card's media type", () => {
    render(
      <GenreChips genres={["Science Fiction", "Drama"]} mediaType="movie" />
    );
    expect(
      screen.getByRole("link", { name: "Science Fiction" })
    ).toHaveAttribute("href", "/genre/science-fiction?type=movie");
    expect(screen.getByRole("link", { name: "Drama" })).toHaveAttribute(
      "href",
      "/genre/drama?type=movie"
    );
  });

  it("maps TV genre names and drops the type for film-only genres", () => {
    render(
      <GenreChips genres={["Sci-Fi & Fantasy", "Horror"]} mediaType="tv" />
    );
    expect(
      screen.getByRole("link", { name: "Sci-Fi & Fantasy" })
    ).toHaveAttribute("href", "/genre/science-fiction?type=tv");
    expect(screen.getByRole("link", { name: "Horror" })).toHaveAttribute(
      "href",
      "/genre/horror"
    );
  });

  it("renders unknown genres as plain text and respects max", () => {
    render(
      <GenreChips
        genres={["Telenovela", "Comedy", "Drama"]}
        mediaType="movie"
        max={2}
      />
    );
    expect(screen.getByText("Telenovela").tagName).toBe("SPAN");
    expect(screen.getByRole("link", { name: "Comedy" })).toBeInTheDocument();
    expect(screen.queryByText("Drama")).not.toBeInTheDocument();
  });
});

describe("PersonLinks", () => {
  it("links people by id", () => {
    render(
      <PersonLinks
        people={[
          { id: 1, name: "Lana Wachowski" },
          { id: 2, name: "Lilly Wachowski" },
        ]}
        fallbackNames="Lana Wachowski, Lilly Wachowski"
        role="directing"
      />
    );
    expect(
      screen.getByRole("link", { name: "Lilly Wachowski" })
    ).toHaveAttribute("href", "/person/2?role=directing");
  });

  it("falls back to name lookups when ids are missing", () => {
    render(
      <PersonLinks
        people={[]}
        fallbackNames="Christopher Nolan"
        role="directing"
      />
    );
    expect(
      screen.getByRole("link", { name: "Christopher Nolan" })
    ).toHaveAttribute("href", "/person?name=Christopher+Nolan&role=directing");
  });

  it("renders nothing for Unknown", () => {
    const { container } = render(
      <PersonLinks people={[]} fallbackNames="Unknown" role="directing" />
    );
    expect(container).toBeEmptyDOMElement();
  });
});
