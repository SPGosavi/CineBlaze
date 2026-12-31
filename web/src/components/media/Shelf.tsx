import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { SanitizedMedia } from "@cineblaze/shared";
import HorizontalScroll from "@/components/ui/HorizontalScroll";
import PosterTile from "@/components/media/PosterTile";
import Label from "@/components/ui/Label";

export interface ShelfProps {
  title: string;
  items: SanitizedMedia[];
  /** Marks the first few posters as priority — used on the top shelf only. */
  priority?: boolean;
  density?: "spacious" | "compact";
  /** Optional "See all" destination. */
  href?: string;
  /** Extra control in the header, e.g. a "Clear" button. */
  action?: React.ReactNode;
}

/**
 * A titled, horizontally scrollable shelf with varied density.
 */
export default function Shelf({
  title,
  items,
  priority = false,
  density = "compact",
  href,
  action,
}: ShelfProps) {
  return (
    <section className="space-y-4">
      {/* Label head on a 1px rule */}
      <div className="flex items-center gap-3 border-b border-rule pb-2">
        <h2 className="min-w-0 font-display font-medium text-lg text-ink">
          {title}
        </h2>
        <Label size="xs" className="ml-auto shrink-0 tabular-nums">
          {items.length} titles
        </Label>
        {action}
        {href && (
          <Link
            href={href}
            className="inline-flex min-h-[32px] shrink-0 items-center gap-0.5 rounded-control px-2 font-body text-xs font-medium text-ink-2 transition-colors duration-short ease-out hover:bg-paper-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2 active:translate-y-[1px]"
          >
            See all
            <span className="sr-only"> {title.toLowerCase()}</span>
            <ChevronRight size={14} aria-hidden="true" />
          </Link>
        )}
      </div>

      <HorizontalScroll>
        {items.map((item, index) => (
          <PosterTile
            key={`${item.media_type}-${item.id}`}
            item={item}
            priority={priority && index < 4}
            density={density}
          />
        ))}
      </HorizontalScroll>
    </section>
  );
}
