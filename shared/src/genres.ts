import type { MediaType } from "./index.js";

/**
 * Canonical genre registry, shared by the API (discover queries) and the web
 * app (genre chip -> slug links).
 *
 * TMDB uses different genre ids for movies and TV, and TV has no Horror,
 * Thriller, Romance, Music or History genres at all. Keeping both id lists on
 * one entry is what lets a "Science Fiction" chip on a film and a
 * "Sci-Fi & Fantasy" chip on a series land on the same page.
 */
export interface GenreDef {
  /** URL segment. */
  slug: string;
  /** Display name. */
  label: string;
  /** One line under the page title. */
  description: string;
  /** TMDB movie genre ids, OR-ed. Empty = not browsable as films. */
  movieGenreIds: number[];
  /** TMDB TV genre ids, OR-ed. Empty = not browsable as series. */
  tvGenreIds: number[];
  /** Extra TMDB keyword filter, OR-ed (e.g. anime). */
  keywordIds?: number[];
  /** Lower-case names TMDB (or our own maps) may use for this genre. */
  aliases: string[];
}

/** TMDB keyword "anime". */
export const ANIME_KEYWORD_ID = 210024;

/*
 * Order matters for alias lookup: first match wins. "Action & Adventure"
 * (a TV-only TMDB genre) is listed under Action, so it resolves there.
 */
export const GENRES: readonly GenreDef[] = [
  {
    slug: "action",
    label: "Action",
    description: "Chases, fights and set pieces built to move.",
    movieGenreIds: [28],
    tvGenreIds: [10759],
    aliases: ["action", "action & adventure"],
  },
  {
    slug: "adventure",
    label: "Adventure",
    description: "Journeys, quests and worlds worth getting lost in.",
    movieGenreIds: [12],
    tvGenreIds: [10759],
    aliases: ["adventure"],
  },
  {
    slug: "animation",
    label: "Animation",
    description: "Hand-drawn, stop-motion and CG stories of every kind.",
    movieGenreIds: [16],
    tvGenreIds: [16],
    aliases: ["animation"],
  },
  {
    slug: "anime",
    label: "Anime",
    description:
      "Japanese animation, from shōnen epics to quiet slices of life.",
    movieGenreIds: [16],
    tvGenreIds: [16],
    keywordIds: [ANIME_KEYWORD_ID],
    aliases: ["anime"],
  },
  {
    slug: "comedy",
    label: "Comedy",
    description: "Sharp, silly or warm — things that make you laugh.",
    movieGenreIds: [35],
    tvGenreIds: [35],
    aliases: ["comedy"],
  },
  {
    slug: "crime",
    label: "Crime",
    description: "Heists, detectives and the people on both sides of the law.",
    movieGenreIds: [80],
    tvGenreIds: [80],
    aliases: ["crime"],
  },
  {
    slug: "documentary",
    label: "Documentary",
    description: "Real people, real events, told with a point of view.",
    movieGenreIds: [99],
    tvGenreIds: [99],
    aliases: ["documentary"],
  },
  {
    slug: "drama",
    label: "Drama",
    description: "Character-driven stories with something at stake.",
    movieGenreIds: [18],
    tvGenreIds: [18],
    aliases: ["drama"],
  },
  {
    slug: "family",
    label: "Family",
    description: "Stories the whole room can watch together.",
    movieGenreIds: [10751],
    tvGenreIds: [10751],
    aliases: ["family"],
  },
  {
    slug: "fantasy",
    label: "Fantasy",
    description: "Magic, myth and worlds that bend the rules.",
    movieGenreIds: [14],
    tvGenreIds: [10765],
    aliases: ["fantasy"],
  },
  {
    slug: "history",
    label: "History",
    description: "The past, dramatised — wars, reigns and turning points.",
    movieGenreIds: [36],
    tvGenreIds: [],
    aliases: ["history", "biographical", "biopic"],
  },
  {
    slug: "horror",
    label: "Horror",
    description: "Dread, jump scares and things that follow you home.",
    movieGenreIds: [27],
    tvGenreIds: [],
    aliases: ["horror"],
  },
  {
    slug: "kids",
    label: "Kids",
    description: "Series made for younger viewers.",
    movieGenreIds: [],
    tvGenreIds: [10762],
    aliases: ["kids"],
  },
  {
    slug: "music",
    label: "Music",
    description: "Musicals, concert films and stories set to a beat.",
    movieGenreIds: [10402],
    tvGenreIds: [],
    aliases: ["music", "musical"],
  },
  {
    slug: "mystery",
    label: "Mystery",
    description: "Clues, secrets and a question that needs an answer.",
    movieGenreIds: [9648],
    tvGenreIds: [9648],
    aliases: ["mystery"],
  },
  {
    slug: "reality",
    label: "Reality",
    description: "Competitions, makeovers and unscripted drama.",
    movieGenreIds: [],
    tvGenreIds: [10764],
    aliases: ["reality"],
  },
  {
    slug: "romance",
    label: "Romance",
    description: "Love stories — sweeping, awkward or heartbreaking.",
    movieGenreIds: [10749],
    tvGenreIds: [],
    aliases: ["romance", "romantic"],
  },
  {
    slug: "science-fiction",
    label: "Science fiction",
    description: "Futures, technology and ideas pushed to the edge.",
    movieGenreIds: [878],
    tvGenreIds: [10765],
    aliases: ["science fiction", "sci-fi", "sci-fi & fantasy"],
  },
  {
    slug: "thriller",
    label: "Thriller",
    description: "Tension, twists and stakes that keep climbing.",
    movieGenreIds: [53],
    tvGenreIds: [],
    aliases: ["thriller", "suspense"],
  },
  {
    slug: "tv-movie",
    label: "TV movie",
    description: "Feature-length stories made for television.",
    movieGenreIds: [10770],
    tvGenreIds: [],
    aliases: ["tv movie"],
  },
  {
    slug: "war",
    label: "War",
    description: "Conflict, courage and its cost.",
    movieGenreIds: [10752],
    tvGenreIds: [10768],
    aliases: ["war", "war & politics"],
  },
  {
    slug: "western",
    label: "Western",
    description: "Frontiers, outlaws and long shadows at noon.",
    movieGenreIds: [37],
    tvGenreIds: [37],
    aliases: ["western"],
  },
];

const BY_SLUG = new Map(GENRES.map((genre) => [genre.slug, genre]));

const BY_ALIAS = new Map<string, string>();
for (const genre of GENRES) {
  for (const alias of genre.aliases) {
    if (!BY_ALIAS.has(alias)) BY_ALIAS.set(alias, genre.slug);
  }
}

export function getGenreBySlug(slug: string): GenreDef | undefined {
  return BY_SLUG.get(slug.toLowerCase());
}

/** "Science Fiction" | "Sci-Fi" | "Sci-Fi & Fantasy" -> "science-fiction". */
export function genreSlugFromName(name: string): string | null {
  const key = name.trim().toLowerCase();
  if (!key) return null;
  return BY_ALIAS.get(key) ?? (BY_SLUG.has(key) ? key : null);
}

/** Which media types a genre can be browsed as. */
export function genreMediaTypes(genre: GenreDef): MediaType[] {
  const types: MediaType[] = [];
  if (genre.movieGenreIds.length > 0) types.push("movie");
  if (genre.tvGenreIds.length > 0) types.push("tv");
  return types;
}
