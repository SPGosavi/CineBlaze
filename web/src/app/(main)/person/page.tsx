import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { isPersonRole } from "@cineblaze/shared";
import { lookupPerson } from "@/lib/server-api";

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
  const id = await lookupPerson(personName, validRole);
  if (!id) notFound();

  redirect(`/person/${id}${validRole ? `?role=${validRole}` : ""}`);
}
