"use client";

import { useEffect, useMemo, useState } from "react";
import { DECADES, type Decade, type SanitizedMedia } from "@cineblaze/shared";
import { DECADE_LABELS, type RatingSource } from "@/lib/browse";
import MediaCard from "@/components/media/MediaCard";
import Button from "@/components/ui/Button";
import FilterGroup from "@/components/browse/FilterGroup";
import RatingFilter, {
  type RatingValues,
} from "@/components/browse/RatingFilter";

export interface FilmographyItem {
  item: SanitizedMedia;
  note?: string;
  popularity: number;
}

type TypeFilter = "all" | "movie" | "tv";
type SortKey = "newest" | "oldest" | "top_rated" | "popular";

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
  { value: "top_rated", label: "Top rated" },
  { value: "popular", label: "Popular" },
];

const PAGE_SIZE = 24;

function decadeOf(date: string): Decade | null {
  const year = Number(date.slice(0, 4));
  if (!Number.isInteger(year) || year < 1800) return null;
  if (year < 1970) return "older";
  const decade = `${Math.floor(year / 10) * 10}s`;
  return (DECADES as readonly string[]).includes(decade)
    ? (decade as Decade)
    : null;
}

function numericRating(value: string | null): number | null {
  if (!value) return null;
  const parsed = parseFloat(value.replace("%", ""));
  return Number.isFinite(parsed) ? parsed : null;
}

export interface FilmographyState {
  type: TypeFilter;
  sort: SortKey;
  decade: Decade | null;
  ratings: RatingValues;
}

/** Applies filmography filters; exported for tests. */
export function filterFilmography(
  entries: FilmographyItem[],
  state: FilmographyState
): FilmographyItem[] {
  const filtered = entries.filter(({ item }) => {
    if (state.type !== "all" && item.media_type !== state.type) return false;
    if (state.decade && decadeOf(item.release_date) !== state.decade) {
      return false;
    }
    const { tmdb, imdb, rt } = state.ratings;
    if (tmdb && (item.vote_average ?? 0) < tmdb) return false;
    if (imdb && (numericRating(item.imdb_rating) ?? -1) < imdb) return false;
    if (rt && (numericRating(item.rotten_tomatoes) ?? -1) < rt) return false;
    return true;
  });

  const byDate = (a: FilmographyItem, b: FilmographyItem) => {
    // Undated (announced) titles sit at the "newest" end.
    const ad = a.item.release_date || "9999";
    const bd = b.item.release_date || "9999";
    return bd.localeCompare(ad);
  };

  switch (state.sort) {
    case "oldest":
      return [...filtered].sort((a, b) => byDate(b, a));
    case "top_rated":
      return [...filtered].sort(
        (a, b) => (b.item.vote_average ?? 0) - (a.item.vote_average ?? 0)
      );
    case "popular":
      return [...filtered].sort((a, b) => b.popularity - a.popularity);
    default:
      return [...filtered].sort(byDate);
  }
}

function readState(): Partial<FilmographyState> {
  if (typeof window === "undefined") return {};
  const params = new URLSearchParams(window.location.search);
  const type = params.get("f_type");
  const sort = params.get("f_sort");
  const decade = params.get("f_decade");
  const ratings: RatingValues = {};
  for (const source of ["tmdb", "imdb", "rt"] as RatingSource[]) {
    const value = Number(params.get(`f_${source}`));
    if (value > 0) ratings[source] = value;
  }
  return {
    ...(type === "movie" || type === "tv" ? { type } : {}),
    ...(SORT_OPTIONS.some((o) => o.value === sort)
      ? { sort: sort as SortKey }
      : {}),
    ...((DECADES as readonly string[]).includes(decade ?? "")
      ? { decade: decade as Decade }
      : {}),
    ratings,
  };
}

/**
 * The full filmography with client-side filters. Every credit is already in
 * the payload, so filtering here is instant and costs no extra requests; the
 * state is mirrored into `f_*` URL params so a filtered view can be shared.
 */
export default function FilmographyGrid({
  entries,
  personName,
}: {
  entries: FilmographyItem[];
  personName: string;
}) {
  const [state, setState] = useState<FilmographyState>({
    type: "all",
    sort: "newest",
    decade: null,
    ratings: {},
  });
  const [visible, setVisible] = useState(PAGE_SIZE);

  // Hydrate from the URL after mount so server and client markup agree.
  useEffect(() => {
    const fromUrl = readState();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time sync from the URL
    setState((s) => ({ ...s, ...fromUrl }));
  }, []);

  const update = (patch: Partial<FilmographyState>) => {
    const next = { ...state, ...patch };
    setState(next);
    setVisible(PAGE_SIZE);

    const params = new URLSearchParams(window.location.search);
    const set = (key: string, value: string | null) =>
      value ? params.set(key, value) : params.delete(key);
    set("f_type", next.type === "all" ? null : next.type);
    set("f_sort", next.sort === "newest" ? null : next.sort);
    set("f_decade", next.decade);
    for (const source of ["tmdb", "imdb", "rt"] as RatingSource[]) {
      const value = next.ratings[source];
      set(`f_${source}`, value ? String(value) : null);
    }
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}`
    );
  };

  const hasMovies = entries.some((e) => e.item.media_type === "movie");
  const hasTv = entries.some((e) => e.item.media_type === "tv");
  const decades = useMemo(
    () =>
      DECADES.filter((decade) =>
        entries.some((e) => decadeOf(e.item.release_date) === decade)
      ),
    [entries]
  );

  const results = useMemo(
    () => filterFilmography(entries, state),
    [entries, state]
  );
  const shown = results.slice(0, visible);

  return (
    <div className="space-y-5">
      <div className="space-y-3 rounded-well border border-rule bg-paper-2 p-4">
        {hasMovies && hasTv && (
          <FilterGroup<TypeFilter>
            label="Type"
            value={state.type}
            onChange={(type) => type && update({ type })}
            options={[
              { value: "all", label: "All" },
              { value: "movie", label: "Films" },
              { value: "tv", label: "Series" },
            ]}
          />
        )}
        <FilterGroup<SortKey>
          label="Sort"
          value={state.sort}
          onChange={(sort) => sort && update({ sort })}
          options={SORT_OPTIONS}
        />
        {decades.length > 1 && (
          <FilterGroup<Decade>
            label="Decade"
            value={state.decade}
            onChange={(decade) => update({ decade })}
            options={[
              { value: null, label: "Any" },
              ...decades.map((decade) => ({
                value: decade,
                label: DECADE_LABELS[decade],
              })),
            ]}
          />
        )}
        <RatingFilter
          values={state.ratings}
          onChange={(source, value) =>
            update({ ratings: { ...state.ratings, [source]: value } })
          }
        />
      </div>

      <p
        aria-live="polite"
        className="font-body text-sm text-muted tabular-nums"
      >
        {results.length === entries.length
          ? `${entries.length} ${entries.length === 1 ? "title" : "titles"}`
          : `${results.length} of ${entries.length} titles`}
      </p>

      {results.length === 0 ? (
        <p className="rounded-well border border-rule bg-paper-2 px-6 py-10 text-center font-body text-sm text-muted">
          No {personName} titles match these filters.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 md:gap-6 lg:grid-cols-4 xl:grid-cols-5">
          {shown.map(({ item, note }, index) => (
            <MediaCard
              key={`${item.media_type}-${item.id}`}
              item={item}
              note={note}
              hideDirector
              priority={index < 5}
            />
          ))}
        </div>
      )}

      {results.length > visible && (
        <div className="flex justify-center">
          <Button
            variant="ghost"
            shape="soft"
            className="focus-visible:outline-focus active:translate-y-[1px]"
            onClick={() => setVisible((v) => v + PAGE_SIZE)}
          >
            Show more ({results.length - visible} left)
          </Button>
        </div>
      )}
    </div>
  );
}
