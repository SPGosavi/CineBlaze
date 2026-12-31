import Image from "next/image";
import Link from "next/link";
import { User } from "lucide-react";
import type { PersonRole, PersonSummary } from "@cineblaze/shared";
import { TMDB_PROFILE_BASE_URL } from "@/lib/constants";

const DEPARTMENT_ROLE: Record<string, PersonRole> = {
  Directing: "directing",
  Acting: "acting",
  Writing: "writing",
  Production: "producing",
};

export function personHref(person: PersonSummary): string {
  const role = DEPARTMENT_ROLE[person.department];
  return role ? `/person/${person.id}?role=${role}` : `/person/${person.id}`;
}

/** People whose name matched a direct search, shown above the titles. */
export default function PeopleStrip({ people }: { people: PersonSummary[] }) {
  if (people.length === 0) return null;

  return (
    <section aria-labelledby="people-heading" className="space-y-3">
      <h2
        id="people-heading"
        className="font-display text-lg font-medium text-ink"
      >
        People
      </h2>
      <ul className="flex flex-wrap gap-3">
        {people.map((person) => (
          <li key={person.id}>
            <Link
              href={personHref(person)}
              className="flex min-w-[220px] max-w-sm items-center gap-3 rounded-well border border-rule bg-paper-2 p-2.5 pr-4 transition-colors duration-short ease-out hover:border-muted/50 hover:bg-paper-3 focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2 active:translate-y-[1px]"
            >
              <span className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-paper-3">
                {person.profile_path ? (
                  <Image
                    src={`${TMDB_PROFILE_BASE_URL}${person.profile_path}`}
                    alt=""
                    fill
                    sizes="48px"
                    unoptimized
                    className="object-cover"
                  />
                ) : (
                  <User size={18} aria-hidden="true" className="text-muted" />
                )}
              </span>
              <span className="min-w-0">
                <span
                  title={person.name}
                  className="block truncate font-body text-sm font-medium text-ink"
                >
                  {person.name}
                </span>
                <span className="flex min-w-0 gap-x-3 font-body text-xs text-muted">
                  {person.department ? (
                    <span className="shrink-0">{person.department}</span>
                  ) : null}
                  {person.known_for.length > 0 ? (
                    <span className="truncate">
                      {person.known_for.slice(0, 2).join(", ")}
                    </span>
                  ) : null}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
