/** Centred spinner for full-page loading states. */
export default function FullPageSpinner() {
  return (
    <div
      role="status"
      className="min-h-screen bg-paper flex items-center justify-center text-accent"
    >
      <div
        aria-hidden="true"
        className="motion-safe:animate-spin rounded-full h-10 w-10 border-2 border-rule border-t-accent"
      />
      <span className="sr-only">Loading</span>
    </div>
  );
}
