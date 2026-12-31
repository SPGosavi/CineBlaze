import {
  BROWSE_SORTS,
  DECADES,
  isMediaType,
  type BrowseFilters,
  type BrowseSort,
  type Decade,
} from "@cineblaze/shared";
import { getLanguageName } from "./language";

type SearchParams = Record<string, string | string[] | undefined>;

export const DEFAULT_BROWSE_FILTERS: BrowseFilters = {
  type: "movie",
  sort: "popular",
  page: 1,
};

export const SORT_LABELS: Record<BrowseSort, string> = {
  popular: "Popular",
  top_rated: "Top rated",
  newest: "Newest",
  oldest: "Oldest",
};

export const DECADE_LABELS: Record<Decade, string> = {
  "2020s": "2020s",
  "2010s": "2010s",
  "2000s": "2000s",
  "1990s": "1990s",
  "1980s": "1980s",
  "1970s": "1970s",
  older: "Older",
};

const LANGUAGE_CODES = [
  "en",
  "hi",
  "ta",
  "te",
  "ml",
  "kn",
  "mr",
  "bn",
  "ko",
  "ja",
  "zh",
  "es",
  "fr",
  "de",
  "it",
  "pt",
  "tr",
  "th",
] as const;

export const BROWSE_LANGUAGES = LANGUAGE_CODES.map((code) => ({
  code,
  label: getLanguageName(code),
}));

export type RatingSource = "tmdb" | "imdb" | "rt";

export const RATING_PRESETS: Record<
  RatingSource,
  {
    label: string;
    icon: string;
    values: number[];
    format: (v: number) => string;
  }
> = {
  tmdb: {
    label: "TMDB",
    icon: "/icons/tmdb.svg",
    values: [6, 7, 8],
    format: (v) => `${v}+`,
  },
  imdb: {
    label: "IMDb",
    icon: "/icons/imdb.svg",
    values: [6, 7, 8],
    format: (v) => `${v}+`,
  },
  rt: {
    label: "Rotten Tomatoes",
    icon: "/icons/rt-fresh.svg",
    values: [60, 75, 90],
    format: (v) => `${v}%+`,
  },
};

const RATING_KEY: Record<RatingSource, keyof BrowseFilters> = {
  tmdb: "minTmdb",
  imdb: "minImdb",
  rt: "minRt",
};

export function ratingFilterKey(source: RatingSource): keyof BrowseFilters {
  return RATING_KEY[source];
}

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

function boundedNumber(
  raw: string | undefined,
  min: number,
  max: number
): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= min || value > max) return undefined;
  return value;
}

/**
 * URL -> filters. Lenient: anything invalid falls back to the default rather
 * than throwing, so a hand-edited URL still renders a page.
 */
export function parseBrowseSearchParams(params: SearchParams): BrowseFilters {
  const type = first(params.type);
  const sort = first(params.sort);
  const decade = first(params.decade);
  const lang = first(params.lang);
  const page = Number(first(params.page));

  const filters: BrowseFilters = {
    type: isMediaType(type) ? type : DEFAULT_BROWSE_FILTERS.type,
    sort: (BROWSE_SORTS as readonly string[]).includes(sort ?? "")
      ? (sort as BrowseSort)
      : DEFAULT_BROWSE_FILTERS.sort,
    page: Number.isInteger(page) && page >= 1 && page <= 50 ? page : 1,
  };

  if ((DECADES as readonly string[]).includes(decade ?? "")) {
    filters.decade = decade as Decade;
  }
  if (lang && /^[a-z]{2}$/.test(lang)) filters.lang = lang;

  const minTmdb = boundedNumber(first(params.tmdb), 0, 10);
  const minImdb = boundedNumber(first(params.imdb), 0, 10);
  const minRt = boundedNumber(first(params.rt), 0, 100);
  if (minTmdb !== undefined) filters.minTmdb = minTmdb;
  if (minImdb !== undefined) filters.minImdb = minImdb;
  if (minRt !== undefined) filters.minRt = Math.round(minRt);

  return filters;
}

/** Filters -> query string, omitting defaults so URLs stay short. */
export function toQueryString(
  f: BrowseFilters,
  { includeDefaults = false }: { includeDefaults?: boolean } = {}
): string {
  const params = new URLSearchParams();
  if (includeDefaults || f.type !== DEFAULT_BROWSE_FILTERS.type)
    params.set("type", f.type);
  if (includeDefaults || f.sort !== DEFAULT_BROWSE_FILTERS.sort)
    params.set("sort", f.sort);
  if (f.decade) params.set("decade", f.decade);
  if (f.lang) params.set("lang", f.lang);
  if (f.minTmdb) params.set("tmdb", String(f.minTmdb));
  if (f.minImdb) params.set("imdb", String(f.minImdb));
  if (f.minRt) params.set("rt", String(f.minRt));
  if (includeDefaults || f.page !== 1) params.set("page", String(f.page));
  return params.toString();
}

/** True when anything beyond type/sort/page is set. */
export function hasActiveFilters(f: BrowseFilters): boolean {
  return Boolean(f.decade || f.lang || f.minTmdb || f.minImdb || f.minRt);
}
