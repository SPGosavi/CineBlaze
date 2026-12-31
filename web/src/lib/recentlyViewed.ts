import type { SanitizedMedia } from "@cineblaze/shared";
import { sanitizeMediaList } from "./sanitize";

/**
 * "Recently viewed" lives only in this browser's localStorage: no account,
 * no backend, no cost. Entries are trimmed to what a poster tile needs.
 */
export const RECENT_STORAGE_KEY = "cineblaze:recent";
export const RECENT_LIMIT = 12;
const CHANGE_EVENT = "cineblaze:recent-change";

type StoredItem = Pick<
  SanitizedMedia,
  | "id"
  | "media_type"
  | "title"
  | "poster_path"
  | "release_date"
  | "vote_average"
  | "genres"
  | "original_language"
  | "imdb_rating"
  | "rotten_tomatoes"
>;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    // Private mode or blocked storage.
    return null;
  }
}

let cachedRaw: string | null = null;
let cachedItems: SanitizedMedia[] = [];
const EMPTY: SanitizedMedia[] = [];

/** Stable snapshot for `useSyncExternalStore`: same array until data changes. */
export function readRecent(): SanitizedMedia[] {
  const raw = storage()?.getItem(RECENT_STORAGE_KEY) ?? null;
  if (raw === cachedRaw) return cachedItems;
  cachedRaw = raw;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    cachedItems = Array.isArray(parsed)
      ? sanitizeMediaList(parsed).slice(0, RECENT_LIMIT)
      : [];
  } catch {
    cachedItems = [];
  }
  return cachedItems;
}

export function readRecentOnServer(): SanitizedMedia[] {
  return EMPTY;
}

function write(items: StoredItem[]): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(RECENT_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Quota exceeded: recently viewed is a nicety, never an error.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Moves (or adds) a title to the front of the list. */
export function pushRecent(item: SanitizedMedia): void {
  const entry: StoredItem = {
    id: item.id,
    media_type: item.media_type,
    title: item.title,
    poster_path: item.poster_path,
    release_date: item.release_date,
    vote_average: item.vote_average,
    genres: item.genres.slice(0, 3),
    original_language: item.original_language,
    imdb_rating: item.imdb_rating,
    rotten_tomatoes: item.rotten_tomatoes,
  };
  const rest = readRecent().filter(
    (existing) =>
      !(existing.id === item.id && existing.media_type === item.media_type)
  );
  write([entry, ...rest].slice(0, RECENT_LIMIT));
}

export function clearRecent(): void {
  storage()?.removeItem(RECENT_STORAGE_KEY);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Subscribes to changes from this tab and from other tabs. */
export function subscribeRecent(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === RECENT_STORAGE_KEY) onChange();
  };
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}
