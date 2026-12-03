import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { ForYouResponse } from "@cineblaze/shared";
import { ForYouProvider } from "./ForYouContext";
import ForYouShelf from "@/components/personalization/ForYouShelf";
import * as AuthContextModule from "./AuthContext";
import type { AuthState } from "@/hooks/useAuth";
import api from "@/lib/api";

vi.mock("@/lib/api", () => ({
  default: {
    get: vi.fn(),
  },
}));

const mockForYouResponse: ForYouResponse = {
  recommendations: [
    {
      id: 550,
      title: "Fight Club",
      release_date: "1999-10-15",
      overview: "An insomniac office worker.",
      poster_path: "/pB8BM7pdSp6B6Ih7QZ4DrQ3PmJK.jpg",
      vote_average: 8.4,
      media_type: "movie",
      genres: ["Drama"],
      director: "David Fincher",
      cast: ["Brad Pitt"],
      providers: [],
      imdb_rating: "8.8",
      rotten_tomatoes: "79%",
      original_language: "en",
    },
  ],
  reason: "Based on your recent taste in Drama",
  profileUsed: true,
};

function mockAuth(uid: string | null, loading = false) {
  vi.spyOn(AuthContextModule, "useAuthContext").mockReturnValue({
    user: uid ? ({ uid } as unknown as AuthState["user"]) : null,
    loading,
    submitting: false,
    loginError: "",
    login: vi.fn(),
    signup: vi.fn(),
    continueAsGuest: vi.fn(),
    logout: vi.fn(),
  });
}

describe("ForYouContext & ForYouShelf persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loads /for-you once and does not reload when returning to homepage", async () => {
    mockAuth("user-1");
    const getMock = vi.mocked(api.get).mockResolvedValue({
      data: mockForYouResponse,
    });

    function AppHarness({ showHome }: { showHome: boolean }) {
      return (
        <ForYouProvider>
          {showHome ? <ForYouShelf /> : <div>Media Details Page</div>}
        </ForYouProvider>
      );
    }

    const { rerender } = render(<AppHarness showHome />);

    await waitFor(() => {
      expect(screen.getByText("Fight Club")).toBeInTheDocument();
    });
    expect(getMock).toHaveBeenCalledTimes(1);

    // Navigate away to a media detail page or watchlist (unmounts ForYouShelf)
    rerender(<AppHarness showHome={false} />);
    expect(screen.getByText("Media Details Page")).toBeInTheDocument();
    expect(screen.queryByText("Fight Club")).not.toBeInTheDocument();

    // Return to homepage (remounts ForYouShelf): immediately shows cached picks without reloading
    rerender(<AppHarness showHome />);
    expect(screen.getByText("Fight Club")).toBeInTheDocument();
    expect(
      screen.queryByText("Finding your personalized picks…")
    ).not.toBeInTheDocument();
    expect(getMock).toHaveBeenCalledTimes(1);
  });

  it("does not reload when user object reference refreshes with the same uid", async () => {
    mockAuth("user-1");
    const getMock = vi.mocked(api.get).mockResolvedValue({
      data: mockForYouResponse,
    });

    const { rerender } = render(
      <ForYouProvider>
        <ForYouShelf />
      </ForYouProvider>
    );

    await waitFor(() => {
      expect(screen.getByText("Fight Club")).toBeInTheDocument();
    });
    expect(getMock).toHaveBeenCalledTimes(1);

    // New User object reference with same uid
    mockAuth("user-1");
    rerender(
      <ForYouProvider>
        <ForYouShelf />
      </ForYouProvider>
    );

    expect(screen.getByText("Fight Club")).toBeInTheDocument();
    expect(getMock).toHaveBeenCalledTimes(1);
  });

  it("fetches fresh picks when switching to a different user", async () => {
    mockAuth("user-1");
    const getMock = vi
      .mocked(api.get)
      .mockResolvedValueOnce({ data: mockForYouResponse })
      .mockResolvedValueOnce({
        data: {
          ...mockForYouResponse,
          recommendations: [
            {
              ...mockForYouResponse.recommendations[0],
              id: 680,
              title: "Pulp Fiction",
            },
          ],
        },
      });

    const { rerender } = render(
      <ForYouProvider>
        <ForYouShelf />
      </ForYouProvider>
    );

    await waitFor(() => {
      expect(screen.getByText("Fight Club")).toBeInTheDocument();
    });

    mockAuth("user-2");
    rerender(
      <ForYouProvider>
        <ForYouShelf />
      </ForYouProvider>
    );

    await waitFor(() => {
      expect(screen.getByText("Pulp Fiction")).toBeInTheDocument();
    });
    expect(getMock).toHaveBeenCalledTimes(2);
  });
});
