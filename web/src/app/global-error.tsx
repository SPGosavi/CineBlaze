"use client";

import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";
import { AlertTriangle } from "lucide-react";
import Button from "@/components/ui/Button";
import "./globals.css";

/**
 * Root error boundary. Catches unhandled errors that bubble past
 * layout boundaries and root layouts.
 *
 * It replaces the root layout when active, so it imports the global
 * stylesheet itself to keep the theme tokens.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Global application error:", error);
    try {
      Sentry.captureException(error);
    } catch {
      // Sentry uninitialized or disabled in local development
    }
  }, [error]);

  return (
    <html lang="en" className="overflow-x-clip">
      <body className="min-h-screen overflow-x-clip bg-paper text-ink flex items-center justify-center p-6 font-body">
        <div className="max-w-md w-full text-center flex flex-col items-center gap-4">
          <div className="mb-2 inline-flex h-12 w-12 items-center justify-center rounded-full bg-error/10 text-error">
            <AlertTriangle size={24} aria-hidden="true" />
          </div>
          <h1 className="font-display text-2xl font-medium text-ink">
            Something went wrong
          </h1>
          <p className="text-sm text-muted">
            {error.message ||
              "A critical error occurred while rendering the page."}
          </p>
          {error.digest && (
            <p className="font-outlier text-xs text-muted">
              Error Digest: {error.digest}
            </p>
          )}
          <div className="pt-2">
            <Button variant="ember" onClick={() => reset()}>
              Try again
            </Button>
          </div>
        </div>
      </body>
    </html>
  );
}
