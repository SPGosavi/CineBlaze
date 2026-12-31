import Image from "next/image";
import Link from "next/link";
import NavLinks from "./NavLinks";
import AccountPanel from "./AccountPanel";
import MobileAccountButton from "./MobileAccountButton";

/**
 * App shell: desktop sidebar, mobile top bar, mobile bottom bar, and footer attribution.
 */
export default function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-paper font-body text-ink md:flex-row">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      {/* Mobile top bar */}
      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-rule bg-paper-2 p-4 md:hidden">
        <Link
          href="/"
          className="flex items-center gap-2.5 focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2 rounded-control"
        >
          <Image
            src="/logo.svg"
            alt=""
            width={32}
            height={32}
            aria-hidden="true"
            className="rounded-lg"
          />
          <span className="font-display text-lg font-medium tracking-tight text-ink">
            CineBlaze
          </span>
        </Link>
        <MobileAccountButton />
      </header>

      {/* Desktop sidebar */}
      <aside className="hidden w-64 flex-shrink-0 flex-col border-r border-rule bg-paper-2 md:flex">
        <Link
          href="/"
          className="flex items-center gap-3 p-6 focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-[-4px] rounded-well"
        >
          <Image
            src="/logo.svg"
            alt=""
            width={36}
            height={36}
            aria-hidden="true"
            className="rounded-xl"
          />
          <span className="font-display text-xl font-medium tracking-tight text-ink">
            CineBlaze
          </span>
        </Link>

        <nav className="mt-2 flex-1 space-y-1 px-4">
          <NavLinks />
        </nav>

        <div className="border-t border-rule p-4">
          <AccountPanel />
        </div>
      </aside>

      {/* Main content pane */}
      <main
        id="main"
        tabIndex={-1}
        className="scrollbar-thin relative flex-1 overflow-y-auto bg-paper flex flex-col justify-between focus:outline-none"
      >
        <div className="mx-auto w-full max-w-7xl p-4 md:p-8 flex-1">
          {children}
        </div>

        {/* Footer attribution (TMDB + JustWatch terms compliance) */}
        <footer className="border-t border-rule px-4 pt-6 pb-24 md:px-8 md:pb-6 text-center text-xs text-muted font-body">
          <p className="max-w-prose mx-auto">
            Film data via TMDB. Streaming availability provided by JustWatch.
            This product uses the TMDB API but is not endorsed or certified by
            TMDB.
          </p>
        </footer>
      </main>

      {/* Mobile bottom nav */}
      <nav className="pb-safe fixed bottom-0 z-30 flex w-full justify-around border-t border-rule bg-paper-2/95 p-2 backdrop-blur-md md:hidden">
        <NavLinks short />
      </nav>
    </div>
  );
}
