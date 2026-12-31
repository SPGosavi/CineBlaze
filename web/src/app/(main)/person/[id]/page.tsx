import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronRight } from "lucide-react";
import {
  isPersonRole,
  type FilmographyEntry,
  type PersonResponse,
  type PersonRole,
} from "@cineblaze/shared";
import { getPerson } from "@/lib/server-api";
import { sanitizeMedia, sanitizeMediaList } from "@/lib/sanitize";
import { SITE_NAME, TMDB_IMAGE_BASE_URL } from "@/lib/constants";
import Frame from "@/components/ui/Frame";
import Poster from "@/components/ui/Poster";
import Figure from "@/components/ui/Figure";
import Label from "@/components/ui/Label";
import HorizontalScroll from "@/components/ui/HorizontalScroll";
import PosterTile from "@/components/media/PosterTile";
import FilmographyGrid, {
  type FilmographyItem,
} from "@/components/person/FilmographyGrid";
import { MediaGridSkeleton } from "@/components/ui/Skeleton";
import { FailedToLoad } from "@/components/ui/StatePanels";

const ROLE_LABELS: Record<PersonRole, string> = {
  directing: "Directed",
  acting: "Acted",
  writing: "Wrote",
  producing: "Produced",
};

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

type LoadResult =
  | { status: "ok"; data: PersonResponse }
  | { status: "missing" }
  | { status: "failed"; reason: string };

async function load(props: PageProps<"/person/[id]">): Promise<LoadResult> {
  const { id: rawId } = await props.params;
  const { role } = await props.searchParams;
  const id = parseId(rawId);
  if (!id) return { status: "missing" };
  const result = await getPerson(id, isPersonRole(role) ? role : undefined);
  if (result.status === "ok") return result;
  // getPerson maps the API's 404 to "empty"; any other failure is an outage
  // and must not masquerade as a missing page.
  if (result.status === "empty") return { status: "missing" };
  return { status: "failed", reason: result.reason };
}

export async function generateMetadata(
  props: PageProps<"/person/[id]">
): Promise<Metadata> {
  const result = await load(props);
  if (result.status === "missing") return { title: "Not found" };
  if (result.status === "failed") {
    return { title: "Person", robots: { index: false, follow: true } };
  }

  const { person } = result.data;
  const description =
    person.biography.slice(0, 160) ||
    `Filmography, ratings and where to watch titles by ${person.name}.`;
  const image = person.profile_path
    ? `${TMDB_IMAGE_BASE_URL}${person.profile_path}`
    : undefined;

  return {
    title: `${person.name} — filmography`,
    description,
    alternates: { canonical: `/person/${person.id}` },
    openGraph: {
      type: "profile",
      title: `${person.name} · ${SITE_NAME}`,
      description,
      url: `/person/${person.id}`,
      ...(image ? { images: [{ url: image, alt: person.name }] } : {}),
    },
  };
}

function formatDate(date: string | null): string | null {
  if (!date) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime())
    ? null
    : parsed.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      });
}

function creditNote(entry: FilmographyEntry, role: PersonRole): string {
  if (role === "acting") {
    return entry.character ? `as ${entry.character}` : "";
  }
  if (role === "directing" && entry.media_type === "tv") {
    return entry.jobs.includes("Creator") ? "Creator" : "Directed episodes";
  }
  return entry.jobs.length > 1 ? entry.jobs.join(", ") : "";
}

function PersonStructuredData({ data }: { data: PersonResponse }) {
  const { person } = data;
  const schema = {
    "@context": "https://schema.org",
    "@type": "Person",
    name: person.name,
    ...(person.profile_path
      ? { image: `${TMDB_IMAGE_BASE_URL}${person.profile_path}` }
      : {}),
    ...(person.birthday ? { birthDate: person.birthday } : {}),
    ...(person.deathday ? { deathDate: person.deathday } : {}),
    ...(person.imdb_id
      ? { sameAs: [`https://www.imdb.com/name/${person.imdb_id}/`] }
      : {}),
  };
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
    />
  );
}

export default async function PersonPage(props: PageProps<"/person/[id]">) {
  const result = await load(props);
  if (result.status === "missing") notFound();
  if (result.status === "failed") {
    return (
      <div className="space-y-6 pb-20 md:pb-10">
        <h1 className="font-display text-2xl font-medium tracking-tight text-ink">
          Person
        </h1>
        <FailedToLoad what="this person" reason={result.reason} />
        <Link
          href="/"
          className="inline-flex min-h-[36px] items-center rounded-badge font-body text-sm text-ink-2 underline-offset-2 hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2"
        >
          Back to Discover
        </Link>
      </div>
    );
  }
  const data = result.data;

  const { person, role, availableRoles, stats } = data;
  const born = formatDate(person.birthday);
  const died = formatDate(person.deathday);
  const bio = person.biography.trim();
  const bioParagraphs = bio.split(/\n+/).filter(Boolean);
  const metaParts = [
    person.known_for_department,
    born ? `Born ${born}` : null,
    person.place_of_birth,
    died ? `Died ${died}` : null,
  ].filter((part): part is string => Boolean(part));

  const knownFor = sanitizeMediaList(data.knownFor);
  const entries: FilmographyItem[] = data.filmography.flatMap((entry) => {
    const item = sanitizeMedia(entry);
    return item
      ? [
          {
            item,
            note: creditNote(entry, role) || undefined,
            popularity: entry.popularity,
          },
        ]
      : [];
  });

  const statParts: React.ReactNode[] = [
    <span key="count">
      <Figure value={stats.count} size="sm" className="text-ink" />{" "}
      {stats.count === 1 ? "title" : "titles"}
    </span>,
  ];
  if (stats.firstYear && stats.latestYear) {
    statParts.push(
      <span key="years">
        <Figure
          value={
            stats.firstYear === stats.latestYear
              ? `${stats.firstYear}`
              : `${stats.firstYear}–${stats.latestYear}`
          }
          size="sm"
          className="text-ink"
        />
      </span>
    );
  }
  if (stats.avgTmdb) {
    statParts.push(
      <span key="avg">
        avg TMDB{" "}
        <Figure
          value={stats.avgTmdb.toFixed(1)}
          size="sm"
          className="text-ink"
        />
      </span>
    );
  }

  return (
    <article className="space-y-12 pb-20 font-body text-ink md:pb-10">
      <PersonStructuredData data={data} />

      <div className="grid items-start gap-8 md:grid-cols-[minmax(0,220px)_1fr]">
        <div className="mx-auto w-40 sm:w-48 md:w-full">
          <Frame aspectRatio="poster" hasScrim>
            <Poster
              path={person.profile_path}
              alt={`${person.name} portrait`}
              priority
              sizes="(max-width: 768px) 192px, 220px"
            />
          </Frame>
        </div>

        <div className="space-y-5">
          <nav aria-label="Breadcrumb" className="text-xs text-muted">
            <ol className="flex items-center gap-1.5">
              <li>
                <Link
                  href="/"
                  className="rounded-badge hover:text-ink focus-visible:outline-2 focus-visible:outline-focus"
                >
                  Discover
                </Link>
              </li>
              <li aria-hidden="true">
                <ChevronRight size={14} aria-hidden="true" />
              </li>
              <li aria-current="page" className="text-ink-2">
                {person.name}
              </li>
            </ol>
          </nav>

          <div className="space-y-2">
            <h1 className="font-display text-3xl font-medium leading-[1.05] tracking-tight md:text-5xl">
              {person.name}
            </h1>
            {metaParts.length > 0 && (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
                {metaParts.map((part, index) => (
                  <span
                    key={part}
                    className={index > 0 ? "border-l border-rule pl-3" : ""}
                  >
                    {part}
                  </span>
                ))}
              </p>
            )}
          </div>

          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
            {statParts.map((part, index) => (
              <span
                key={index}
                className={index > 0 ? "border-l border-rule pl-3" : ""}
              >
                {part}
              </span>
            ))}
          </p>

          {availableRoles.length > 1 && (
            <nav aria-label="Credits" className="flex flex-wrap gap-2">
              {availableRoles.map((r) => (
                <Link
                  key={r}
                  href={`/person/${person.id}?role=${r}`}
                  aria-current={r === role ? "page" : undefined}
                  className={`inline-flex min-h-[36px] items-center rounded-control border px-3.5 py-1.5 text-sm font-medium transition-colors duration-short ease-out focus-visible:outline-2 focus-visible:outline-offset-2 active:translate-y-[1px] ${
                    r === role
                      ? "border-accent bg-accent text-accent-ink focus-visible:outline-ink"
                      : "border-rule bg-paper-2 text-ink hover:border-muted/50 hover:bg-paper-3 focus-visible:outline-focus"
                  }`}
                >
                  {ROLE_LABELS[r]}
                </Link>
              ))}
            </nav>
          )}

          {bio && (
            <section className="space-y-2">
              <Label as="h2" size="xs">
                Biography
              </Label>
              <p className="max-w-[65ch] text-sm leading-relaxed text-ink-2 md:text-base">
                {bioParagraphs[0]}
              </p>
              {bioParagraphs.length > 1 && (
                <details className="max-w-[65ch]">
                  <summary className="inline-flex min-h-[36px] cursor-pointer items-center rounded text-sm font-medium text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-focus">
                    Read more
                  </summary>
                  <div className="space-y-3 text-sm leading-relaxed text-ink-2 md:text-base">
                    {bioParagraphs.slice(1).map((p, i) => (
                      <p key={i}>{p}</p>
                    ))}
                  </div>
                </details>
              )}
            </section>
          )}
        </div>
      </div>

      {knownFor.length > 0 && (
        <section className="space-y-4 border-t border-rule pt-8">
          <h2 className="font-display text-xl font-medium">Known for</h2>
          <HorizontalScroll>
            {knownFor.map((item) => (
              <PosterTile key={`${item.media_type}-${item.id}`} item={item} />
            ))}
          </HorizontalScroll>
        </section>
      )}

      <section className="space-y-4 border-t border-rule pt-8">
        <h2 className="font-display text-xl font-medium">
          Filmography
          <span className="ml-2 font-body text-sm font-normal text-muted">
            {ROLE_LABELS[role].toLowerCase()}
          </span>
        </h2>
        <Suspense fallback={<MediaGridSkeleton count={10} />}>
          <FilmographyGrid entries={entries} personName={person.name} />
        </Suspense>
      </section>
    </article>
  );
}
