"use client";

import SlidingTitle from "@/components/ui/SlidingTitle";
import Link from "next/link";
import type { SanitizedMedia } from "@cineblaze/shared";
import { Sparkles } from "lucide-react";
import { isInTheatres, releaseYear } from "@/lib/sanitize";
import { getLanguageName } from "@/lib/language";
import Poster from "@/components/ui/Poster";
import Frame from "@/components/ui/Frame";
import Figure from "@/components/ui/Figure";
import Label from "@/components/ui/Label";
import Rating from "@/components/ui/Rating";
import WatchlistButton from "@/components/media/WatchlistButton";
import TrackedResultLink from "@/components/search/TrackedResultLink";
import GenreChips from "@/components/media/GenreChips";
import PersonLinks from "@/components/media/PersonLinks";
import TheatreBadge from "@/components/media/TheatreBadge";

export interface MediaCardProps {
  item: SanitizedMedia;
  priority?: boolean;
  searchQuery?: string;
  attributionTags?: string[];
  /** Extra context line, e.g. a role on a filmography ("as Bruce Wayne"). */
  note?: string;
  /** Hide the director byline (on that director's own page). */
  hideDirector?: boolean;
}

/**
 * Editorial Media Card in Kiln aesthetic.
 *
 * Distinct typography (Boska display title, Geist metadata), Frame poster containment,
 * Heat-ramp rating signature, and clean focus rings.
 */
export default function MediaCard({
  item,
  priority = false,
  searchQuery,
  attributionTags = [],
  note,
  hideDirector = false,
}: MediaCardProps) {
  const year = releaseYear(item);
  const isTv = item.media_type === "tv";
  const language = getLanguageName(item.original_language);
  const inTheatres = isInTheatres(item);
  const imdbNum = item.imdb_rating ? parseFloat(item.imdb_rating) : null;
  const rtNum = item.rotten_tomatoes
    ? parseFloat(item.rotten_tomatoes.replace("%", ""))
    : null;

  const titleLinkContent = <SlidingTitle text={item.title} />;

  const showDirector =
    !hideDirector && Boolean(item.director) && item.director !== "Unknown";

  return (
    <article className="group relative flex h-full flex-col overflow-hidden rounded-card border border-rule bg-paper-2 transition-[border-color,transform] duration-short ease-out hover:-translate-y-0.5 hover:border-muted/50 motion-reduce:hover:translate-y-0">
      {/* Poster in Frame */}
      <Frame aspectRatio="poster" hasScrim>
        {searchQuery ? (
          <TrackedResultLink
            href={`/${item.media_type}/${item.id}`}
            query={searchQuery}
            selectedResultId={item.id}
            srLabel={`View details for ${item.title} (${year})`}
            className="block h-full w-full focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-[-2px]"
          >
            <Poster
              path={item.poster_path}
              alt={`${item.title} poster`}
              priority={priority}
              sizes="(max-width: 768px) 50vw, (max-width: 1200px) 33vw, 220px"
              className="transition-opacity duration-short group-hover:opacity-90"
            />
          </TrackedResultLink>
        ) : (
          <Link
            href={`/${item.media_type}/${item.id}`}
            className="block h-full w-full focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-[-2px]"
          >
            <Poster
              path={item.poster_path}
              alt={`${item.title} poster`}
              priority={priority}
              sizes="(max-width: 768px) 50vw, (max-width: 1200px) 33vw, 220px"
              className="transition-opacity duration-short group-hover:opacity-90"
            />
          </Link>
        )}
        <div className="pointer-events-none absolute top-2 left-2 z-10 flex flex-col items-start gap-1">
          <span className="rounded-badge border border-rule bg-paper-2/90 px-2 py-0.5 font-body text-xs leading-4 font-medium text-ink">
            {isTv ? "TV" : "Film"}
          </span>
          {inTheatres && <TheatreBadge />}
        </div>
      </Frame>

      {/* Card Body */}
      <div className="flex flex-1 flex-col justify-between gap-2 p-3">
        <div className="space-y-2">
          {/* Title in Boska */}
          <h3 className="font-body text-base font-medium text-ink transition-colors duration-short ease-out group-hover:text-accent">
            {searchQuery ? (
              <TrackedResultLink
                href={`/${item.media_type}/${item.id}`}
                query={searchQuery}
                selectedResultId={item.id}
                className="rounded-badge focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2"
              >
                {titleLinkContent}
              </TrackedResultLink>
            ) : (
              <Link
                href={`/${item.media_type}/${item.id}`}
                className="rounded-badge focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2"
              >
                {titleLinkContent}
              </Link>
            )}
          </h3>

          {/* Metadata byline (Geist) */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-body text-muted">
            {year === "N/A" ? (
              <span>Announced</span>
            ) : (
              year && <Figure value={year} size="sm" className="text-muted" />
            )}
            {language && <span>{language}</span>}
            {showDirector && (
              <PersonLinks
                people={item.directors}
                fallbackNames={item.director}
                role="directing"
                className="min-w-0 max-w-[140px] truncate"
              />
            )}
          </div>

          {note && (
            <p className="font-body text-xs text-ink-2 line-clamp-1">{note}</p>
          )}

          <GenreChips
            genres={item.genres}
            mediaType={item.media_type}
            max={2}
            size="sm"
            className="-m-1 max-h-[40px] overflow-hidden p-1"
          />

          {item.match_reason ? (
            <p className="flex gap-1.5 font-body text-xs leading-snug text-ink-2 line-clamp-2">
              <Sparkles
                size={12}
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-accent"
              />
              <span>{item.match_reason}</span>
            </p>
          ) : (
            attributionTags.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-body text-accent">
                {attributionTags.slice(0, 2).map((tag) => (
                  <span key={tag}>{tag}</span>
                ))}
              </div>
            )
          )}
        </div>

        {/* Rating Row (the signature) */}
        <div className="border-t border-rule pt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs shrink-0">
          {imdbNum != null && (
            <Rating score={imdbNum} maxScore={10} source="IMDb" size="sm" />
          )}
          {rtNum != null && (
            <Rating score={rtNum} maxScore={100} source="RT" size="sm" />
          )}
          {imdbNum == null && rtNum == null && item.vote_average > 0 && (
            <Rating
              score={item.vote_average}
              maxScore={10}
              source="TMDB"
              size="sm"
            />
          )}
          {imdbNum == null &&
            rtNum == null &&
            (!item.vote_average || item.vote_average === 0) && (
              <Label size="xs">Not rated</Label>
            )}
        </div>
      </div>

      {/* Watchlist overlay button */}
      <div className="absolute top-2 right-2 z-20">
        <WatchlistButton item={item} />
      </div>
    </article>
  );
}
