import Link from "next/link";
import {
  genreMediaTypes,
  genreSlugFromName,
  getGenreBySlug,
  type MediaType,
} from "@cineblaze/shared";

export interface GenreChipsProps {
  genres: string[];
  mediaType: MediaType;
  max?: number;
  size?: "sm" | "md";
  className?: string;
}

/**
 * Genre names as links into `/genre/[slug]`.
 *
 * The link carries the card's media type so a series' "Drama" chip opens
 * drama series — unless that genre has no TV listing on TMDB, in which case
 * the page's own default applies. Unknown genres stay as plain text.
 */
export default function GenreChips({
  genres,
  mediaType,
  max,
  size = "md",
  className = "",
}: GenreChipsProps) {
  const visible = (max ? genres.slice(0, max) : genres).filter(Boolean);
  if (visible.length === 0) return null;

  const sizeClass =
    size === "sm"
      ? "min-h-[26px] px-2 py-0.5 text-[11px]"
      : "min-h-[30px] px-3 py-1 text-xs";
  const base = `inline-flex items-center rounded-full border border-rule bg-paper-2 font-body font-medium text-ink/90 ${sizeClass}`;

  return (
    <ul
      aria-label="Genres"
      className={`flex flex-wrap items-center gap-1.5 ${className}`}
    >
      {visible.map((name) => {
        const slug = genreSlugFromName(name);
        const genre = slug ? getGenreBySlug(slug) : undefined;
        if (!genre) {
          return (
            <li key={name}>
              <span className={base}>{name}</span>
            </li>
          );
        }
        const href = genreMediaTypes(genre).includes(mediaType)
          ? `/genre/${genre.slug}?type=${mediaType}`
          : `/genre/${genre.slug}`;
        return (
          <li key={name}>
            <Link
              href={href}
              className={`${base} transition-colors duration-short hover:border-muted/50 hover:text-accent focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2`}
            >
              {name}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
