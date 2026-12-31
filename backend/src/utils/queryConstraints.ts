import { GENRE_ID_MAP } from "./languageMap.js";

/**
 * Deterministic extra constraints read straight from the query text, so the
 * default (no-LLM) parameter extraction understands exclusions, runtime,
 * streaming platform and year ranges without spending a model call.
 */

/** Words people use for a genre that are not TMDB genre names. */
const GENRE_ALIASES: Record<string, string> = {
  scary: "horror",
  horrors: "horror",
  gore: "horror",
  gory: "horror",
  romantic: "romance",
  romcom: "romance",
  "rom-com": "romance",
  love: "romance",
  animated: "animation",
  anime: "animation",
  cartoon: "animation",
  cartoons: "animation",
  musicals: "musical",
  comedies: "comedy",
  funny: "comedy",
  documentaries: "documentary",
  thrillers: "thriller",
  violent: "action",
  violence: "action",
};

function toGenre(word: string): string | null {
  const w = word.toLowerCase();
  if (GENRE_ALIASES[w]) return GENRE_ALIASES[w];
  if (w in GENRE_ID_MAP) return w;
  // "horrors" / "westerns" → singular, when the singular is a known genre.
  const singular = w.replace(/s$/, "");
  return singular in GENRE_ID_MAP ? singular : null;
}

const EXCLUSION_PATTERN =
  /\b(?:not|no|without|nothing|non|avoid|skip|except)(?:\s+(?:too|very|a|any|the))?[\s-]+([a-z][a-z-]*)/gi;

export interface ParsedConstraints {
  exclude_genres: string[];
  max_runtime: number | null;
  providers: string[];
  /** "YYYY-YYYY", or null when no range was named. */
  yearRange: string | null;
  /** The query with every consumed phrase blanked out. */
  remaining: string;
}

/** Streaming platforms, longest alias first so "prime video" beats "prime". */
const PROVIDER_ALIASES: Array<[RegExp, string]> = [
  [/\b(?:disney\s*\+?\s*)?(?:jio\s*)?hotstar\b/i, "hotstar"],
  [/\b(?:amazon\s+)?prime(?:\s+video)?\b/i, "prime"],
  [/\bnetflix\b/i, "netflix"],
  [/\bjio\s*cinema\b/i, "jiocinema"],
  [/\bzee\s*5\b/i, "zee5"],
  [/\bsony\s*liv\b/i, "sonyliv"],
  [/\bapple\s*tv\s*\+?/i, "appletv"],
  [/\bhulu\b/i, "hulu"],
  [/\bdisney\s*(?:\+|plus)/i, "disney"],
];

export function parseQueryConstraints(
  query: string,
  now: Date = new Date()
): ParsedConstraints {
  let text = ` ${query.toLowerCase()} `;
  const blank = (match: string) => {
    text = text.replace(match, " ");
  };

  // Exclusions ("not horror", "no romance", "without anime", "nothing scary").
  const exclude = new Set<string>();
  for (const match of [...text.matchAll(EXCLUSION_PATTERN)]) {
    const genre = toGenre(match[1]);
    if (genre) {
      exclude.add(genre);
      blank(match[0]);
    }
  }

  // Runtime ("under 2 hours", "less than 90 minutes", "short").
  let max_runtime: number | null = null;
  const runtime =
    /\b(?:under|less than|shorter than|below|max(?:imum)?|within|at most)\s+(\d+(?:\.\d+)?|an?|one|two|three)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/i.exec(
      text
    );
  if (runtime) {
    const words: Record<string, number> = {
      a: 1,
      an: 1,
      one: 1,
      two: 2,
      three: 3,
    };
    const amount = words[runtime[1]] ?? Number(runtime[1]);
    const minutes = /^h/i.test(runtime[2]) ? amount * 60 : amount;
    if (minutes >= 20 && minutes <= 300) max_runtime = Math.round(minutes);
    blank(runtime[0]);
  } else if (/\bshort\b(?!\s+(?:film|story|stories|movie)s?\b)/i.test(text)) {
    max_runtime = 100;
    text = text.replace(/\bshort\b/i, " ");
  }

  // Platforms ("on netflix", "prime video", "hotstar").
  const providers: string[] = [];
  for (const [pattern, key] of PROVIDER_ALIASES) {
    const match = pattern.exec(text);
    if (match && !providers.includes(key)) {
      providers.push(key);
      blank(match[0]);
    }
  }
  text = text.replace(/\b(?:on|streaming on|available on)\s+(?=\s|$)/gi, " ");

  // Year ranges.
  const year = now.getFullYear();
  let yearRange: string | null = null;
  const between =
    /\b(?:between|from)\s+((?:19|20)\d{2})\s+(?:and|to|-)\s+((?:19|20)\d{2})\b/i.exec(
      text
    );
  const after = /\b(?:after|since|post)\s+((?:19|20)\d{2})\b/i.exec(text);
  const before = /\b(?:before|pre|until|prior to)\s+((?:19|20)\d{2})\b/i.exec(
    text
  );
  const lastYears =
    /\b(?:last|past)\s+(\d{1,2}|two|three|four|five|ten)\s+years?\b/i.exec(
      text
    );
  const recent = /\b(?:recent|recently released|latest)\b/i.exec(text);

  if (between) {
    const [a, b] = [Number(between[1]), Number(between[2])].sort(
      (x, y) => x - y
    );
    yearRange = `${a}-${b}`;
    blank(between[0]);
  } else if (after) {
    const from = Number(after[1]) + (/since/i.test(after[0]) ? 0 : 1);
    yearRange = `${Math.min(from, year)}-${year}`;
    blank(after[0]);
  } else if (before) {
    yearRange = `1900-${Number(before[1]) - 1}`;
    blank(before[0]);
  } else if (lastYears) {
    const words: Record<string, number> = {
      two: 2,
      three: 3,
      four: 4,
      five: 5,
      ten: 10,
    };
    const n = words[lastYears[1].toLowerCase()] ?? Number(lastYears[1]);
    if (n > 0) {
      yearRange = `${year - n}-${year}`;
      blank(lastYears[0]);
    }
  } else if (recent) {
    yearRange = `${year - 3}-${year}`;
    blank(recent[0]);
  }

  return {
    exclude_genres: [...exclude],
    max_runtime,
    providers,
    yearRange,
    remaining: text.replace(/\s+/g, " ").trim(),
  };
}

/**
 * Converts an `era` value ("1990s", "90s", "2015", "2016-2026") into an
 * inclusive TMDB date window.
 */
export function eraToDateRange(
  era: string | null | undefined
): { gte: string; lte: string } | null {
  if (!era) return null;
  const value = era.trim().toLowerCase();

  const range = /^((?:19|20)\d{2})\s*[-–]\s*((?:19|20)\d{2})$/.exec(value);
  if (range) {
    return { gte: `${range[1]}-01-01`, lte: `${range[2]}-12-31` };
  }

  const decade = /^((?:19|20)\d)0s$/.exec(value);
  if (decade) {
    const start = Number(`${decade[1]}0`);
    return { gte: `${start}-01-01`, lte: `${start + 9}-12-31` };
  }

  const shortDecade = /^([3-9]0)s$/.exec(value);
  if (shortDecade) {
    const start = 1900 + Number(shortDecade[1]);
    return { gte: `${start}-01-01`, lte: `${start + 9}-12-31` };
  }

  const exact = /^((?:19|20)\d{2})$/.exec(value);
  if (exact) return { gte: `${exact[1]}-01-01`, lte: `${exact[1]}-12-31` };

  // Anything else that still carries a year ("early 2000s") → that decade.
  const loose = /((?:19|20)\d)\d/.exec(value);
  if (loose) {
    const start = Number(`${loose[1]}0`);
    return { gte: `${start}-01-01`, lte: `${start + 9}-12-31` };
  }
  return null;
}
