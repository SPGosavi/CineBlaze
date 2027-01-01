import { Suspense } from "react";
import type { Metadata } from "next";
import { getTrending, type TrendingShelfKey } from "@/lib/server-api";
import { sanitizeMediaList } from "@/lib/sanitize";
import { SITE_DESCRIPTION } from "@/lib/constants";
import SearchBar from "@/components/search/SearchBar";
import MoodChips from "@/components/search/MoodChips";
import ForYouShelf from "@/components/personalization/ForYouShelf";
import Shelf from "@/components/media/Shelf";
import RecentlyViewedShelf from "@/components/media/RecentlyViewed";
import GenreBrowseRow from "@/components/browse/GenreBrowseRow";
import { TrendingRowSkeleton } from "@/components/ui/Skeleton";
import { FailedToLoad } from "@/components/ui/StatePanels";
import Well from "@/components/ui/Well";

/**
 * Render dynamically so a transient backend timeout cannot be pinned as a
 * failed full-route HTML response across all visitors for 10 minutes.
 * Healthy shelf payloads are still cached in the Next.js Data Cache via
 * `revalidate: TRENDING_REVALIDATE_SECONDS` in `getTrending`.
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Discover what to watch next",
  description: SITE_DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: { url: "/", title: "Discover what to watch next" },
};

interface ShelfSpec {
  key: TrendingShelfKey;
  title: string;
  density?: "spacious" | "compact";
  href?: string;
}

const SHELVES: ShelfSpec[] = [
  { key: "all", title: "Trending now", density: "spacious" },
  { key: "netflix", title: "Popular on Netflix", density: "compact" },
  { key: "prime", title: "Popular on Prime Video", density: "compact" },
  {
    key: "anime",
    title: "Popular anime",
    density: "compact",
    href: "/genre/anime?type=tv",
  },
];

/**
 * One trending shelf streaming in behind its own Suspense boundary.
 */
async function TrendingShelf({
  shelf,
  title,
  priority,
  density = "compact",
  href,
}: {
  shelf: ShelfSpec["key"];
  title: string;
  priority: boolean;
  density?: "spacious" | "compact";
  href?: string;
}) {
  const result = await getTrending(shelf);

  if (result.status === "failed") {
    return <FailedToLoad what={title.toLowerCase()} reason={result.reason} />;
  }

  if (result.status === "empty") {
    return (
      <section className="space-y-3">
        <h2 className="font-display font-medium text-lg text-muted">{title}</h2>
        <p className="text-sm font-body text-muted">
          Nothing is trending here right now.
        </p>
      </section>
    );
  }

  return (
    <Shelf
      title={title}
      items={sanitizeMediaList(result.data)}
      priority={priority}
      density={density}
      href={href}
    />
  );
}

/**
 * Home / Discover.
 *
 * Screen opens on the search line in a smoked well with the mode selector,
 * followed by mood chips and varied-density shelves streaming behind Suspense.
 */
export default function DiscoverPage() {
  return (
    <div className="space-y-10 pb-20 md:pb-8">
      {/* Search Stage */}
      <Well className="p-4 sm:p-6 md:p-8">
        <div className="mx-auto max-w-3xl space-y-6 text-center">
          <h1 className="mx-auto w-full text-center font-display text-2xl font-medium tracking-tight text-ink md:text-4xl text-balance">
            Find a film by plot, scene, or title.
          </h1>
          <SearchBar />
          <div className="border-t border-rule pt-4">
            <MoodChips />
          </div>
        </div>
      </Well>

      {/* Shelves */}
      <div className="space-y-12">
        <ForYouShelf />
        <RecentlyViewedShelf />
        {SHELVES.map(({ key, title, density, href }, index) => (
          <Suspense key={key} fallback={<TrendingRowSkeleton />}>
            <TrendingShelf
              shelf={key}
              title={title}
              priority={index === 0}
              density={density}
              href={href}
            />
          </Suspense>
        ))}
        <GenreBrowseRow />
      </div>
    </div>
  );
}
