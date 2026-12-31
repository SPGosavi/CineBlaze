import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft, ChevronRight, Info } from "lucide-react";
import {
  GENRES,
  genreMediaTypes,
  getGenreBySlug,
  type BrowseFilters as Filters,
  type GenreDef,
} from "@cineblaze/shared";
import { browseGenre } from "@/lib/server-api";
import { parseBrowseSearchParams, toQueryString } from "@/lib/browse";
import { sanitizeMediaList } from "@/lib/sanitize";
import BrowseFilters from "@/components/browse/BrowseFilters";
import MediaCard from "@/components/media/MediaCard";
import Button from "@/components/ui/Button";
import Figure from "@/components/ui/Figure";
import { MediaGridSkeleton } from "@/components/ui/Skeleton";
import { FailedToLoad } from "@/components/ui/StatePanels";

/** Clamp the type to one this genre supports (e.g. Horror is film-only). */
function effectiveFilters(genre: GenreDef, raw: Filters): Filters {
  const types = genreMediaTypes(genre);
  return types.includes(raw.type) ? raw : { ...raw, type: types[0] };
}

export async function generateMetadata(
  props: PageProps<"/genre/[slug]">
): Promise<Metadata> {
  const { slug } = await props.params;
  const genre = getGenreBySlug(slug);
  if (!genre) return { title: "Not found" };

  const filters = effectiveFilters(
    genre,
    parseBrowseSearchParams(await props.searchParams)
  );
  const kind = filters.type === "tv" ? "series" : "films";
  const canonical =
    filters.type === "tv"
      ? `/genre/${genre.slug}?type=tv`
      : `/genre/${genre.slug}`;

  return {
    title: `${genre.label} ${kind}`,
    description: genre.description,
    alternates: { canonical },
    openGraph: { url: canonical, title: `${genre.label} ${kind}` },
  };
}

function pageHref(slug: string, filters: Filters, page: number): string {
  const query = toQueryString({ ...filters, page });
  return query ? `/genre/${slug}?${query}` : `/genre/${slug}`;
}

async function GenreResults({
  genre,
  filters,
}: {
  genre: GenreDef;
  filters: Filters;
}) {
  const result = await browseGenre(genre.slug, filters);

  if (result.status === "failed") {
    return (
      <FailedToLoad
        what={`${genre.label.toLowerCase()} titles`}
        reason={result.reason}
      />
    );
  }

  const data = result.status === "ok" ? result.data : null;
  const items = sanitizeMediaList(data?.results ?? []);
  const notes = data?.notes ?? [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-rule pb-2">
        <p aria-live="polite" className="font-body text-sm text-muted">
          <Figure
            value={items.length}
            size="sm"
            className="font-medium text-ink"
          />{" "}
          {items.length === 1 ? "title" : "titles"} on this page
          {data?.totalResults ? (
            <>
              {" "}
              of{" "}
              <Figure
                value={data.totalResults.toLocaleString("en-US")}
                size="sm"
                className="text-ink"
              />
            </>
          ) : null}
        </p>
        {filters.page > 1 && (
          <p className="font-body text-xs text-muted tabular-nums">
            Page {filters.page}
          </p>
        )}
      </div>

      {notes.length > 0 && (
        <ul className="space-y-1">
          {notes.map((note) => (
            <li
              key={note}
              className="flex items-start gap-2 font-body text-xs text-muted"
            >
              <Info size={14} aria-hidden="true" className="mt-px shrink-0" />
              {note}
            </li>
          ))}
        </ul>
      )}

      {items.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-well border border-rule bg-paper-2 px-6 py-12 text-center">
          <h2 className="font-display text-lg font-medium text-ink">
            Nothing matches these filters
          </h2>
          <p className="max-w-md font-body text-sm text-muted">
            Try a different decade or loosen the rating filters.
          </p>
          <Button
            href={pageHref(
              genre.slug,
              { type: filters.type, sort: filters.sort, page: 1 },
              1
            )}
            variant="ghost"
            shape="soft"
          >
            Clear filters
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 md:gap-6 lg:grid-cols-4 xl:grid-cols-5">
          {items.map((item, index) => (
            <MediaCard
              key={`${item.media_type}-${item.id}`}
              item={item}
              priority={index < 5}
            />
          ))}
        </div>
      )}

      {(filters.page > 1 || data?.nextPage) && (
        <nav
          aria-label="Pagination"
          className="flex items-center justify-between border-t border-rule pt-4"
        >
          {filters.page > 1 ? (
            <Button
              href={pageHref(genre.slug, filters, filters.page - 1)}
              variant="ghost"
              shape="soft"
              leftIcon={<ChevronLeft size={16} aria-hidden="true" />}
            >
              Previous
            </Button>
          ) : (
            <span />
          )}
          {data?.nextPage ? (
            <Button
              href={pageHref(genre.slug, filters, data.nextPage)}
              variant="ghost"
              shape="soft"
              rightIcon={<ChevronRight size={16} aria-hidden="true" />}
            >
              Next
            </Button>
          ) : null}
        </nav>
      )}
    </div>
  );
}

export default async function GenrePage(props: PageProps<"/genre/[slug]">) {
  const { slug } = await props.params;
  const genre = getGenreBySlug(slug);
  if (!genre) notFound();

  const filters = effectiveFilters(
    genre,
    parseBrowseSearchParams(await props.searchParams)
  );
  const availableTypes = genreMediaTypes(genre);
  const related = GENRES.filter(
    (g) => g.slug !== genre.slug && genreMediaTypes(g).includes(filters.type)
  ).slice(0, 8);

  return (
    <div className="space-y-8 pb-20 md:pb-8">
      <header className="space-y-3">
        <nav aria-label="Breadcrumb" className="font-body text-xs text-muted">
          <ol className="flex items-center gap-1.5">
            <li>
              <Link
                href="/"
                className="rounded-badge hover:text-ink focus-visible:outline-2 focus-visible:outline-focus"
              >
                Discover
              </Link>
            </li>
            <li aria-hidden="true">
              <ChevronRight size={14} aria-hidden="true" />
            </li>
            <li>Genres</li>
            <li aria-hidden="true">
              <ChevronRight size={14} aria-hidden="true" />
            </li>
            <li aria-current="page" className="text-ink-2">
              {genre.label}
            </li>
          </ol>
        </nav>
        <h1 className="font-display text-3xl font-medium tracking-tight text-ink md:text-4xl">
          {genre.label}{" "}
          <span className="text-muted">
            {filters.type === "tv" ? "series" : "films"}
          </span>
        </h1>
        <p className="max-w-[60ch] font-body text-sm text-muted md:text-base">
          {genre.description}
        </p>
      </header>

      <BrowseFilters
        filters={filters}
        availableTypes={availableTypes}
        genreLabel={genre.label}
      />

      <Suspense
        key={toQueryString(filters)}
        fallback={<MediaGridSkeleton count={20} />}
      >
        <GenreResults genre={genre} filters={filters} />
      </Suspense>

      {related.length > 0 && (
        <section aria-labelledby="related-genres" className="space-y-3">
          <h2
            id="related-genres"
            className="font-display text-lg font-medium text-ink"
          >
            More genres
          </h2>
          <ul className="flex flex-wrap gap-2">
            {related.map((g) => (
              <li key={g.slug}>
                <Link
                  href={
                    filters.type === "tv"
                      ? `/genre/${g.slug}?type=tv`
                      : `/genre/${g.slug}`
                  }
                  className="inline-flex min-h-[36px] items-center rounded-control border border-rule bg-paper-2 px-3.5 py-1.5 font-body text-sm font-medium text-ink transition-colors duration-short ease-out hover:border-muted/50 hover:bg-paper-3 focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2 active:translate-y-[1px]"
                >
                  {g.label}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
