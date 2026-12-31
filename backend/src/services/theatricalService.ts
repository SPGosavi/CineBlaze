import * as cache from "../cache/index.js";
import { CacheKeys } from "../cache/index.js";
import { TMDB_API_KEY, THEATRICAL_REGIONS } from "../config.js";
import { fetchTmdb } from "./tmdbService.js";
import { mapSettledLimit } from "../utils/concurrency.js";
import { childLogger } from "../utils/logger.js";
import type { MediaType } from "../types/index.js";

const log = childLogger("theatrical");

/** Six hours, matching the trending shelves the badge decorates. */
const NOW_PLAYING_TTL_SECONDS = 21_600;
const PAGES_PER_REGION = [1, 2];

/**
 * TMDB ids of movies currently in cinemas in any configured region.
 *
 * Cached as an array (sets do not survive JSON) and fails open to an empty
 * set: the "In theatres" badge is decoration, so a TMDB outage should hide
 * badges rather than break a shelf.
 */
export async function getNowPlayingMovieIds(): Promise<Set<number>> {
  if (THEATRICAL_REGIONS.length === 0) return new Set();

  try {
    const { value } = await cache.remember<number[]>(
      CacheKeys.nowPlaying(THEATRICAL_REGIONS.join(",")),
      NOW_PLAYING_TTL_SECONDS,
      async () => {
        const requests = THEATRICAL_REGIONS.flatMap((region) =>
          PAGES_PER_REGION.map(
            (page) =>
              `https://api.themoviedb.org/3/movie/now_playing?api_key=${TMDB_API_KEY}&region=${region}&language=en-US&page=${page}`
          )
        );
        const settled = await mapSettledLimit(requests, (url) =>
          fetchTmdb(url)
        );

        const ids = new Set<number>();
        let succeeded = 0;
        for (const result of settled) {
          if (result.status !== "fulfilled") continue;
          succeeded++;
          for (const item of result.value.results ?? []) {
            if (typeof item.id === "number") ids.add(item.id);
          }
        }
        // Throwing lets `remember` fall back to a stale list instead of
        // caching an empty one for six hours.
        if (succeeded === 0) throw new Error("All now-playing requests failed");
        return [...ids];
      }
    );
    return new Set(value);
  } catch (error) {
    log.warn(
      { err: (error as Error).message },
      "Now-playing lookup failed; theatre badges hidden"
    );
    return new Set();
  }
}

/** Sets `in_theaters` on movies; TV items are left untouched. */
export function markInTheaters<T extends { id: number; media_type: MediaType }>(
  items: T[],
  nowPlaying: Set<number>
): (T & { in_theaters?: boolean })[] {
  return items.map((item) =>
    item.media_type === "movie"
      ? { ...item, in_theaters: nowPlaying.has(item.id) }
      : item
  );
}
