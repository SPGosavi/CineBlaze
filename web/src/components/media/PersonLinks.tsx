import Link from "next/link";
import type { PersonRef, PersonRole } from "@cineblaze/shared";

export interface PersonLinksProps {
  people: PersonRef[];
  /** Display string used when ids are missing (older cached or saved items). */
  fallbackNames: string;
  role: PersonRole;
  className?: string;
  linkClassName?: string;
}

const LINK_CLASS =
  "rounded-badge underline-offset-2 transition-colors duration-short ease-out hover:text-accent hover:underline focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2";

/**
 * Comma-separated links to person pages.
 *
 * Items saved or cached before person ids existed only carry a name, so those
 * link through `/person?name=`, which resolves the id server-side and
 * redirects.
 */
export default function PersonLinks({
  people,
  fallbackNames,
  role,
  className = "",
  linkClassName = "",
}: PersonLinksProps) {
  const links: { key: string; href: string; name: string }[] =
    people.length > 0
      ? people.map((p) => ({
          key: String(p.id),
          href: `/person/${p.id}?role=${role}`,
          name: p.name,
        }))
      : fallbackNames
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name && name !== "Unknown")
          .map((name) => ({
            key: name,
            href: `/person?${new URLSearchParams({ name, role }).toString()}`,
            name,
          }));

  if (links.length === 0) return null;

  return (
    <span className={className}>
      {links.map((link, index) => (
        <span key={link.key}>
          {index > 0 && ", "}
          <Link href={link.href} className={`${LINK_CLASS} ${linkClassName}`}>
            {link.name}
          </Link>
        </span>
      ))}
    </span>
  );
}
