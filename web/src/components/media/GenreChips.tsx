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
      ? "min-h-[32px] px-3 py-1 text-xs"
      : "min-h-[36px] px-3.5 py-1.5 text-sm";
  const base = `inline-flex items-center rounded-control border border-rule bg-paper-2 font-body font-medium text-ink-2 ${sizeClass}`;

  return (
    <ul
      aria-label="Genres"
      className={`flex flex-wrap items-center gap-2 ${className}`}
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
              className={`${base} transition-colors duration-short ease-out hover:border-muted/50 hover:bg-paper-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2 active:translate-y-[1px]`}
            >
              {name}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
