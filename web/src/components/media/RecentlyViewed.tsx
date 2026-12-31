"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { SanitizedMedia } from "@cineblaze/shared";
import {
  clearRecent,
  pushRecent,
  readRecent,
  readRecentOnServer,
  subscribeRecent,
} from "@/lib/recentlyViewed";
import Shelf from "@/components/media/Shelf";
import Button from "@/components/ui/Button";

/** Records the current detail page in "Recently viewed". Renders nothing. */
export function TrackRecentlyViewed({ item }: { item: SanitizedMedia }) {
  useEffect(() => {
    pushRecent(item);
  }, [item]);
  return null;
}

/** Discover shelf of titles this browser opened recently. */
export default function RecentlyViewedShelf() {
  const items = useSyncExternalStore(
    subscribeRecent,
    readRecent,
    readRecentOnServer
  );
  if (items.length === 0) return null;

  return (
    <Shelf
      title="Recently viewed"
      items={items}
      action={
        <Button variant="quiet" onClick={clearRecent} className="text-xs">
          Clear
        </Button>
      }
    />
  );
}
