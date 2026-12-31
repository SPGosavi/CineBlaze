"use client";

import { useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SlidersHorizontal } from "lucide-react";
import {
  BROWSE_SORTS,
  DECADES,
  type BrowseFilters as Filters,
  type MediaType,
} from "@cineblaze/shared";
import {
  BROWSE_LANGUAGES,
  DECADE_LABELS,
  SORT_LABELS,
  hasActiveFilters,
  ratingFilterKey,
  toQueryString,
  type RatingSource,
} from "@/lib/browse";
import Button from "@/components/ui/Button";
import Label from "@/components/ui/Label";
import FilterGroup from "./FilterGroup";
import RatingFilter from "./RatingFilter";

export interface BrowseFiltersProps {
  filters: Filters;
  /** Media types this genre can be browsed as. */
  availableTypes: MediaType[];
  genreLabel: string;
}

/**
 * Filter bar for a genre page. Every change rewrites the URL (and resets to
 * page 1), so the server component re-renders with the new results and the
 * view stays shareable.
 */
export default function BrowseFilters({
  filters,
  availableTypes,
  genreLabel,
}: BrowseFiltersProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  const apply = (next: Filters) => {
    const query = toQueryString({ ...next, page: 1 });
    startTransition(() => {
      router.replace(query ? `${pathname}?${query}` : pathname, {
        scroll: false,
      });
    });
  };

  const update = (patch: Partial<Filters>) => apply({ ...filters, ...patch });

  const setRating = (source: RatingSource, value: number | undefined) =>
    update({ [ratingFilterKey(source)]: value } as Partial<Filters>);

  const advancedCount = [
    filters.lang,
    filters.minTmdb,
    filters.minImdb,
    filters.minRt,
  ].filter(Boolean).length;

  return (
    <section
      aria-label="Filters"
      aria-busy={pending}
      className={`space-y-2 rounded-well border border-rule bg-paper-2 p-4 transition-opacity ${pending ? "opacity-70" : ""}`}
    >
      <FilterGroup<MediaType>
        label="Type"
        value={filters.type}
        onChange={(type) => type && update({ type })}
        options={(["movie", "tv"] as const).map((type) => {
          const enabled = availableTypes.includes(type);
          return {
            value: type,
            label: type === "movie" ? "Films" : "Series",
            disabled: !enabled,
            title: enabled
              ? undefined
              : `${genreLabel} isn't a ${type === "tv" ? "series" : "film"} genre on TMDB`,
          };
        })}
      />

      <FilterGroup
        label="Sort"
        value={filters.sort}
        onChange={(sort) => sort && update({ sort })}
        options={BROWSE_SORTS.map((sort) => ({
          value: sort,
          label: SORT_LABELS[sort],
        }))}
      />

      <FilterGroup
        label="Decade"
        value={filters.decade ?? null}
        onChange={(decade) => update({ decade: decade ?? undefined })}
        options={[
          { value: null, label: "Any" },
          ...DECADES.map((decade) => ({
            value: decade,
            label: DECADE_LABELS[decade],
          })),
        ]}
      />

      <details
        className="group pt-1"
        open={advancedCount > 0 ? true : undefined}
      >
        <summary className="inline-flex min-h-[36px] cursor-pointer list-none items-center gap-2 rounded-full px-1 font-body text-sm font-medium text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
          <SlidersHorizontal size={15} aria-hidden="true" />
          Language & ratings
          {advancedCount > 0 && (
            <span className="rounded-full bg-accent px-1.5 text-xs text-accent-ink">
              {advancedCount}
            </span>
          )}
        </summary>

        <div className="mt-2 space-y-2">
          <div className="flex items-center gap-3">
            <Label
              as="label"
              htmlFor="browse-lang"
              size="xs"
              className="w-24 shrink-0"
            >
              Language
            </Label>
            <select
              id="browse-lang"
              value={filters.lang ?? ""}
              onChange={(event) =>
                update({ lang: event.target.value || undefined })
              }
              className="h-9 min-w-[160px] rounded-full border border-muted bg-paper px-3 font-body text-sm text-ink focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2"
            >
              <option value="">Any language</option>
              {BROWSE_LANGUAGES.map(({ code, label }) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <RatingFilter
            values={{
              tmdb: filters.minTmdb,
              imdb: filters.minImdb,
              rt: filters.minRt,
            }}
            onChange={setRating}
          />
        </div>
      </details>

      {hasActiveFilters(filters) && (
        <div className="flex justify-end border-t border-rule pt-2">
          <Button
            variant="quiet"
            onClick={() =>
              apply({ type: filters.type, sort: filters.sort, page: 1 })
            }
          >
            Clear filters
          </Button>
        </div>
      )}
    </section>
  );
}
