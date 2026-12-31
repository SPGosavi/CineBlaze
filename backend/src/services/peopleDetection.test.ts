import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../cache/index.js", () => ({
  remember: vi.fn(async (_key: string, _ttl: number, load: () => unknown) => ({
    value: await load(),
    fromCache: false,
  })),
  CacheKeys: { personDetect: (c: string) => `personDetect:${c}` },
}));

vi.mock("../utils/http.js", async () => {
  const actual =
    await vi.importActual<typeof import("../utils/http.js")>(
      "../utils/http.js"
    );
  return { ...actual, fetchWithTimeout: vi.fn() };
});

import { fetchWithTimeout } from "../utils/http.js";
import { detectPeopleInQuery, personCandidates } from "./peopleDetection.js";

const fetchMock = vi.mocked(fetchWithTimeout);

function jsonResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as never;
}

describe("personCandidates", () => {
  it("keeps name-like runs and skips genre/language/filler words", () => {
    expect(personCandidates("christopher nolan sci-fi movies")).toEqual([
      "christopher nolan",
    ]);
    expect(personCandidates("hindi comedy with shah rukh khan")).toEqual([
      "shah rukh khan",
      "shah rukh",
    ]);
  });

  it("ignores single name-like words", () => {
    expect(personCandidates("a dark heist in tokyo")).toEqual([]);
  });
});

describe("detectPeopleInQuery", () => {
  beforeEach(() => fetchMock.mockReset());

  it("classifies directors and actors by department", async () => {
    fetchMock.mockImplementation(async (...args: unknown[]) => {
      const url = String(args[0]);
      return jsonResponse({
        results: url.includes("denis%20villeneuve")
          ? [
              {
                name: "Denis Villeneuve",
                known_for_department: "Directing",
                popularity: 9,
              },
            ]
          : [
              {
                name: "Ryan Gosling",
                known_for_department: "Acting",
                popularity: 30,
              },
            ],
      });
    });

    await expect(
      detectPeopleInQuery("denis villeneuve film with ryan gosling")
    ).resolves.toEqual({
      directors: ["Denis Villeneuve"],
      actors: ["Ryan Gosling"],
    });
  });

  it("rejects weak or obscure matches", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        results: [
          {
            name: "Space Cowboy",
            known_for_department: "Acting",
            popularity: 50,
          },
        ],
      })
    );
    await expect(detectPeopleInQuery("space heist caper")).resolves.toEqual({
      actors: [],
      directors: [],
    });
  });
});
