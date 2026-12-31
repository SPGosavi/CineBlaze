import { Ticket } from "lucide-react";

/**
 * Small ember tag marking a film that is currently playing in cinemas.
 * Decorative; callers add the phrase to the nearest link's accessible name.
 */
export default function TheatreBadge({
  className = "",
}: {
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`pointer-events-none inline-flex items-center gap-1 rounded-badge border border-accent/40 bg-paper/85 px-2 py-0.5 font-body text-xs leading-4 font-medium text-accent ${className}`}
    >
      <Ticket size={12} aria-hidden="true" />
      In theatres
    </span>
  );
}
