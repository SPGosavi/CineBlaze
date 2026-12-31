import Link from "next/link";
import { GENRES } from "@cineblaze/shared";

/** "Browse by genre" links on Discover — the way into the genre pages. */
export default function GenreBrowseRow() {
  return (
    <section aria-labelledby="browse-genres" className="space-y-4">
      <div className="border-b border-rule pb-2">
        <h2
          id="browse-genres"
          className="font-display text-lg font-medium text-ink"
        >
          Browse by genre
        </h2>
      </div>
      <ul className="flex flex-wrap gap-2">
        {GENRES.map((genre) => (
          <li key={genre.slug}>
            <Link
              href={`/genre/${genre.slug}`}
              className="inline-flex min-h-[36px] items-center rounded-control border border-rule bg-paper-2 px-3.5 py-1.5 font-body text-sm font-medium text-ink transition-colors duration-short ease-out hover:border-muted/50 hover:bg-paper-3 focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2 active:translate-y-[1px]"
            >
              {genre.label}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
