import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../utils/http.js", async () => {
  const actual =
    await vi.importActual<typeof import("../utils/http.js")>(
      "../utils/http.js"
    );
  return {
    ...actual,
    fetchWithTimeout: vi.fn(),
  };
});

vi.mock("./llm/groq.js", () => ({
  groqChat: vi.fn(),
  groqEmbed: vi.fn(),
}));

import { fetchWithTimeout } from "../utils/http.js";
import { groqChat } from "./llm/groq.js";
import {
  callGroqWithFallback,
  callGroqBrowserSearch,
  callGroqRecommend,
  extractStructuredParamsLocal,
} from "./aiService.js";

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => "",
  } as any;
}

describe("aiService grounding and prompt safeguards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("strips refinement text and mood tags from grounding URLs and tokenizes TMDB keyword lookups", async () => {
    const requestedUrls: string[] = [];
    vi.mocked(fetchWithTimeout).mockImplementation(async (url: string) => {
      requestedUrls.push(url);
      if (url.includes("en.wikipedia.org")) {
        return jsonResponse({ query: { search: [] } });
      }
      if (url.includes("/search/keyword")) {
        return jsonResponse({ results: [] });
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () => "",
      } as any;
    });

    vi.mocked(groqChat).mockResolvedValueOnce(
      JSON.stringify({
        results: [{ title: "Taaza Khabar", year: "2023", media_type: "tv" }],
      })
    );

    const results = await callGroqWithFallback(
      "A hindi series about a man who gets news of future events on his phone; refine with: mind-bending",
      {
        language: "hindi",
        genres: [],
        actors: [],
        directors: [],
        plot_keywords: "man receives news of future events on his phone",
        mood_tags: ["mind-bending"],
        media_types: ["tv"],
        era: null,
        is_generic: false,
      },
      ["Future"]
    );

    expect(results).toEqual([
      { title: "Taaza Khabar", year: "2023", media_type: "tv" },
    ]);

    const wikiUrls = requestedUrls.filter((u) =>
      u.includes("en.wikipedia.org")
    );
    expect(wikiUrls.length).toBeGreaterThan(0);
    for (const u of wikiUrls) {
      expect(decodeURIComponent(u)).not.toContain("refine with");
      expect(decodeURIComponent(u)).not.toContain("mind-bending");
    }

    // Long plot sentences must not hit TMDB /search/multi
    expect(requestedUrls.some((u) => u.includes("/search/multi"))).toBe(false);

    // /search/keyword must receive individual short tokens, not the full sentence
    const keywordUrls = requestedUrls.filter((u) =>
      u.includes("/search/keyword")
    );
    expect(keywordUrls.length).toBeGreaterThan(0);
    for (const u of keywordUrls) {
      const q = new URL(u).searchParams.get("query") ?? "";
      expect(q.split(/\s+/).length).toBe(1);
    }

    // Excluded candidates should appear in the LLM system prompt
    const messages = vi.mocked(groqChat).mock.calls[0][0];
    expect(messages[0].content).toContain("Future");
  });

  it("callGroqBrowserSearch invokes browser_search without responseFormat and extracts fenced JSON", async () => {
    vi.mocked(groqChat).mockResolvedValueOnce(
      'Here is the match:\n```json\n{"results":[{"title":"Taaza Khabar","year":"2023","media_type":"tv"}]}\n```'
    );

    const results = await callGroqBrowserSearch(
      "A hindi series about a man who gets news of future events on his phone",
      {
        language: "hindi",
        genres: [],
        actors: [],
        directors: [],
        plot_keywords: "man gets news of future events on his phone",
        mood_tags: [],
        media_types: ["tv"],
        era: null,
        is_generic: false,
      },
      ["Future"]
    );

    expect(results).toEqual([
      { title: "Taaza Khabar", year: "2023", media_type: "tv" },
    ]);
    const [, opts] = vi.mocked(groqChat).mock.calls[0];
    expect(opts?.tools).toEqual([{ type: "browser_search" }]);
    expect(opts?.responseFormat).toBeNull();
    expect(opts?.provider).toBe("groq");
  });

  it("extractStructuredParamsLocal extracts language, genre, era, and plot keywords without calling LLM", () => {
    const plotQuery = extractStructuredParamsLocal("hindi movie about zombies");
    expect(plotQuery.language).toBe("hindi");
    expect(plotQuery.media_types).toEqual(["movie"]);
    expect(plotQuery.plot_keywords).toBe("zombies");
    expect(plotQuery.is_generic).toBe(false);

    const genericQuery = extractStructuredParamsLocal(
      "90s bollywood comedy movies"
    );
    expect(genericQuery.language).toBe("bollywood");
    expect(genericQuery.genres).toEqual(["comedy"]);
    expect(genericQuery.era).toBe("1990s");
    expect(genericQuery.media_types).toEqual(["movie"]);
    expect(genericQuery.is_generic).toBe(true);
    expect(groqChat).not.toHaveBeenCalled();
  });

  it("extractStructuredParamsLocal reads exclusions, runtime, platforms and year ranges", () => {
    const params = extractStructuredParamsLocal(
      "thriller on netflix, not horror, under 2 hours, after 2015"
    );
    const year = new Date().getFullYear();
    expect(params.genres).toEqual(["thriller"]);
    expect(params.exclude_genres).toEqual(["horror"]);
    expect(params.max_runtime).toBe(120);
    expect(params.providers).toEqual(["netflix"]);
    expect(params.era).toBe(`2016-${year}`);
  });
});

describe("callGroqRecommend", () => {
  it("returns in-range, de-duplicated pool indices with reasons", async () => {
    vi.mocked(groqChat).mockResolvedValueOnce(
      JSON.stringify({
        results: [
          { index: 1, reason: "Gentle comedy about grief" },
          { index: 1, reason: "duplicate" },
          { index: 7, reason: "out of range" },
          { index: 0, reason: "Warm ensemble road trip" },
        ],
      })
    );
    const pool = [0, 1].map((id) => ({
      id,
      title: `T${id}`,
      media_type: "movie" as const,
      release_date: "2010-01-01",
      overview: "",
      poster_path: "",
      vote_average: 7,
      genres: [],
      original_language: "en",
    }));

    await expect(callGroqRecommend("feel good", pool)).resolves.toEqual([
      { index: 1, reason: "Gentle comedy about grief" },
      { index: 0, reason: "Warm ensemble road trip" },
    ]);
  });

  it("returns nothing for an unparseable payload", async () => {
    vi.mocked(groqChat).mockResolvedValueOnce("not json");
    await expect(callGroqRecommend("x", [])).resolves.toEqual([]);
  });
});
