const STAGES = [
  { label: "Reading your description", delay: "0s" },
  { label: "Checking TMDB, Wikipedia and filmographies", delay: "3s" },
  { label: "Verifying the matches", delay: "9s" },
];

/**
 * Loading copy for AI search that names the real stages instead of a fake
 * progress bar. Each stage fades in on a CSS delay; with reduced motion they
 * are all shown at once.
 */
export default function AiSearchProgress() {
  return (
    <div role="status" className="space-y-2">
      <ol className="space-y-1.5 font-body text-xs text-muted">
        {STAGES.map((stage, index) => (
          <li
            key={stage.label}
            style={{ animationDelay: stage.delay }}
            className="flex items-center gap-2 animate-fade-in [animation-fill-mode:both] motion-reduce:animate-none"
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${index === STAGES.length - 1 ? "bg-accent animate-pulse motion-reduce:animate-none" : "bg-muted"}`}
            />
            {stage.label}…
          </li>
        ))}
      </ol>
      <p className="font-body text-xs text-muted/80">
        Uncached searches usually take 15–30 seconds.
      </p>
    </div>
  );
}
