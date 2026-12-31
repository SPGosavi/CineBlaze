import express, { Router } from "express";
import {
  getTrendingAll,
  getTrendingAnime,
  getTrendingIndian,
  getTrendingPlatform,
} from "../controllers/trendingController.js";
import {
  findMovies,
  directSearch,
  getSimilar,
  getSuggestions,
  getMediaById,
  getMediaDetails,
  getMediaExtras,
  submitSearchSelection,
} from "../controllers/searchController.js";
import {
  getForYou,
  postUserEvent,
} from "../controllers/personalizationController.js";
import { rateLimit } from "../middleware/rateLimit.js";
import {
  getGenreBrowse,
  getPersonById,
  getPersonLookup,
} from "../controllers/browseController.js";
import { requireUser } from "../middleware/auth.js";
import {
  validateBody,
  validateParams,
  validateQuery,
  browseQuerySchema,
  genreSlugParamsSchema,
  personLookupQuerySchema,
  personParamsSchema,
  personQuerySchema,
  suggestQuerySchema,
  findMoviesSchema,
  directSearchSchema,
  getSimilarSchema,
  mediaByIdParamsSchema,
  mediaDetailsSchema,
  mediaExtrasSchema,
  searchSelectionSchema,
  userEventSchema,
  trendingPlatformParamsSchema,
  webVitalsSchema,
} from "../middleware/validate.js";
import {
  RATE_LIMIT_AI_PER_HOUR,
  RATE_LIMIT_SUGGEST_PER_HOUR,
  RATE_LIMIT_TMDB_PER_HOUR,
} from "../config.js";
import { logger } from "../utils/logger.js";

const router: Router = express.Router();

/**
 * The expensive limit. Every request behind it is a Groq call with grounding
 * lookups — roughly 30 seconds of compute against a quota we pay for — so it
 * gets its own bucket rather than sharing the generous TMDB one.
 */
const aiLimiter = rateLimit({
  name: "ai",
  capacity: RATE_LIMIT_AI_PER_HOUR,
  windowSeconds: 3_600,
  message:
    "You've used your AI searches for this hour. Try searching an exact title instead.",
});

/** TMDB lookups are cheap and cached; this is an abuse ceiling, not a quota. */
const tmdbLimiter = rateLimit({
  name: "tmdb",
  capacity: RATE_LIMIT_TMDB_PER_HOUR,
  windowSeconds: 3_600,
  message: "Too many lookups this hour. Please try again shortly.",
});

/** Typeahead fires on every pause in typing, so it gets a larger bucket. */
const suggestLimiter = rateLimit({
  name: "suggest",
  capacity: RATE_LIMIT_SUGGEST_PER_HOUR,
  windowSeconds: 3_600,
  message: "Too many suggestions requested. Please try again shortly.",
});

// ─── Trending ───────────────────────────────────────────────────────────────
router.get("/trending/all", tmdbLimiter, getTrendingAll);
router.get("/trending/global", tmdbLimiter, getTrendingAll);
router.get("/trending/indian", tmdbLimiter, getTrendingIndian);
router.get("/trending/anime", tmdbLimiter, getTrendingAnime);
router.get(
  "/trending/platform/:platform",
  tmdbLimiter,
  validateParams(trendingPlatformParamsSchema),
  getTrendingPlatform
);

// ─── Browse & People ────────────────────────────────────────────────────────
router.get(
  "/browse/genre/:slug",
  tmdbLimiter,
  validateParams(genreSlugParamsSchema),
  validateQuery(browseQuerySchema),
  getGenreBrowse
);
// `lookup` must be declared before `:id` or Express would treat it as an id.
router.get(
  "/person/lookup",
  tmdbLimiter,
  validateQuery(personLookupQuerySchema),
  getPersonLookup
);
router.get(
  "/person/:id",
  tmdbLimiter,
  validateParams(personParamsSchema),
  validateQuery(personQuerySchema),
  getPersonById
);

// ─── Media ──────────────────────────────────────────────────────────────────
// Cacheable read used by the Next.js detail page. `POST /media-details` stays
// for the Vite frontend, which looks titles up by name as well as by id.
router.get(
  "/media/:mediaType/:id",
  tmdbLimiter,
  validateParams(mediaByIdParamsSchema),
  getMediaById
);

// ─── Search ─────────────────────────────────────────────────────────────────
router.post(
  "/find-movies",
  aiLimiter,
  validateBody(findMoviesSchema),
  findMovies
);
router.post(
  "/direct-search",
  tmdbLimiter,
  validateBody(directSearchSchema),
  directSearch
);
router.get(
  "/suggest",
  suggestLimiter,
  validateQuery(suggestQuerySchema),
  getSuggestions
);
router.post(
  "/get-similar",
  aiLimiter,
  validateBody(getSimilarSchema),
  getSimilar
);
router.post(
  "/media-details",
  tmdbLimiter,
  validateBody(mediaDetailsSchema),
  getMediaDetails
);
router.post(
  "/media-extras",
  tmdbLimiter,
  validateBody(mediaExtrasSchema),
  getMediaExtras
);
router.post(
  "/search-selection",
  tmdbLimiter,
  validateBody(searchSelectionSchema),
  submitSearchSelection
);

// ─── Personalization ─────────────────────────────────────────────────────────
router.post(
  "/events",
  tmdbLimiter,
  requireUser,
  validateBody(userEventSchema),
  postUserEvent
);
router.get("/for-you", tmdbLimiter, requireUser, getForYou);

// ─── Observability ──────────────────────────────────────────────────────────
router.post("/vitals", validateBody(webVitalsSchema), (req, res) => {
  logger.info({ vital: req.body }, "Web Vital reported");
  res.status(204).end();
});

export default router;
