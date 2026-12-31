import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { isPersonRole } from "@cineblaze/shared";
import { lookupPerson } from "@/lib/server-api";
import { FailedToLoad } from "@/components/ui/StatePanels";

export const metadata: Metadata = {
  title: "Person",
  robots: { index: false, follow: true },
};

/**
 * Name -> person page.
 *
 * Cards cached or saved before person ids existed only know a director's
 * name; their links land here, which resolves the id and redirects.
 */
export default async function PersonByNamePage(props: PageProps<"/person">) {
  const { name, role } = await props.searchParams;
  const personName = typeof name === "string" ? name.trim() : "";
  if (personName.length < 2) notFound();

  const validRole = isPersonRole(role) ? role : undefined;
  const result = await lookupPerson(personName, validRole);
  if (result.status === "empty") notFound();
  if (result.status === "failed") {
    return (
      <div className="space-y-6 pb-20 md:pb-10">
        <h1 className="font-display text-2xl font-medium tracking-tight text-ink">
          {personName}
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

  redirect(`/person/${result.data}${validRole ? `?role=${validRole}` : ""}`);
}
