import type { Request, Response } from "express";
import * as cache from "../cache/index.js";
import { CacheKeys } from "../cache/index.js";
import { browseGenre } from "../services/discoverService.js";
import { getPerson, lookupPersonId } from "../services/personService.js";
import { childLogger } from "../utils/logger.js";
import {
  getGenreBySlug,
  type BrowseFilters,
  type BrowseResponse,
  type BrowseSort,
  type Decade,
  type MediaType,
  type PersonLookupResponse,
  type PersonRole,
} from "../types/index.js";

const log = childLogger("browse");

/** Six hours — discover results move slowly. */
const BROWSE_TTL_SECONDS = 21_600;

interface BrowseQuery {
  type: MediaType;
  sort: BrowseSort;
  decade?: Decade;
  lang?: string;
  tmdb?: number;
  imdb?: number;
  rt?: number;
  page: number;
}

function toFilters(query: BrowseQuery): BrowseFilters {
  return {
    type: query.type,
    sort: query.sort,
    page: query.page,
    ...(query.decade ? { decade: query.decade } : {}),
    ...(query.lang ? { lang: query.lang } : {}),
    ...(query.tmdb ? { minTmdb: query.tmdb } : {}),
    ...(query.imdb ? { minImdb: query.imdb } : {}),
    ...(query.rt ? { minRt: query.rt } : {}),
  };
}

/** `GET /api/browse/genre/:slug` — one page of a genre with filters. */
export const getGenreBrowse = async (
  req: Request,
  res: Response
): Promise<void> => {
  const genre = getGenreBySlug(String(req.params.slug ?? ""));
  if (!genre) {
    res.status(404).json({ error: "Unknown genre" });
    return;
  }

  const filters = toFilters(res.locals.query as BrowseQuery);

  try {
    const { value, hit, stale } = await cache.remember<BrowseResponse>(
      CacheKeys.browse(genre.slug, filters),
      BROWSE_TTL_SECONDS,
      () => browseGenre(genre, filters)
    );
    res.setHeader("X-Cache", stale ? "STALE" : hit ? "HIT" : "MISS");
    res.json(value);
  } catch (error) {
    log.error(
      { err: (error as Error).message, genre: genre.slug },
      "Genre browse failed"
    );
    res.status(502).json({ error: "Could not load this genre right now" });
  }
};

/** `GET /api/person/:id?role=` — bio + filmography for one role. */
export const getPersonById = async (
  req: Request,
  res: Response
): Promise<void> => {
  const id = Number(req.params.id);
  const { role } = (res.locals.query ?? {}) as { role?: PersonRole };

  try {
    const person = await getPerson(id, role);
    if (!person) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json(person);
  } catch (error) {
    log.error({ err: (error as Error).message, id }, "Person fetch failed");
    res.status(502).json({ error: "Could not load this person right now" });
  }
};

/** `GET /api/person/lookup?name=&role=` — name -> TMDB person id. */
export const getPersonLookup = async (
  _req: Request,
  res: Response
): Promise<void> => {
  const { name, role } = res.locals.query as {
    name: string;
    role?: PersonRole;
  };
  try {
    const id = await lookupPersonId(name, role);
    res.json({ id } satisfies PersonLookupResponse);
  } catch {
    res.status(502).json({ error: "Could not look up this person right now" });
  }
};
