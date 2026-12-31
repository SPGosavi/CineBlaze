"use client";

import Image from "next/image";
import { Film, Tv, User } from "lucide-react";
import type { Suggestion } from "@cineblaze/shared";
import { TMDB_PROFILE_BASE_URL } from "@/lib/constants";

export const SUGGESTION_LIST_ID = "search-suggestions";

export function suggestionOptionId(index: number): string {
  return `${SUGGESTION_LIST_ID}-${index}`;
}

export function suggestionHref(suggestion: Suggestion): string {
  return suggestion.kind === "title"
    ? `/${suggestion.media_type}/${suggestion.id}`
    : `/person/${suggestion.id}`;
}

export interface SearchSuggestionsProps {
  suggestions: Suggestion[];
  activeIndex: number;
  onSelect: (suggestion: Suggestion) => void;
  onHover: (index: number) => void;
}

/**
 * Listbox under the "Find a title" input. Focus stays in the input; the
 * active option is announced through `aria-activedescendant`.
 */
export default function SearchSuggestions({
  suggestions,
  activeIndex,
  onSelect,
  onHover,
}: SearchSuggestionsProps) {
  if (suggestions.length === 0) return null;

  return (
    <ul
      id={SUGGESTION_LIST_ID}
      role="listbox"
      aria-label="Suggestions"
      className="absolute inset-x-0 top-full z-30 mt-2 overflow-hidden rounded-control border border-rule bg-paper-2 py-1 shadow-card"
    >
      {suggestions.map((suggestion, index) => {
        const active = index === activeIndex;
        const image =
          suggestion.kind === "title"
            ? suggestion.poster_path
            : suggestion.profile_path;
        const label =
          suggestion.kind === "title" ? suggestion.title : suggestion.name;
        const meta =
          suggestion.kind === "title"
            ? [
                suggestion.media_type === "tv" ? "Series" : "Film",
                suggestion.year,
              ].filter(Boolean)
            : [suggestion.department || "Person"];
        const Icon =
          suggestion.kind === "person"
            ? User
            : suggestion.media_type === "tv"
              ? Tv
              : Film;

        return (
          <li
            key={`${suggestion.kind}-${suggestion.id}`}
            id={suggestionOptionId(index)}
            role="option"
            aria-selected={active}
            // Keep focus in the input so typing is never interrupted.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onSelect(suggestion)}
            onMouseEnter={() => onHover(index)}
            className={`flex cursor-pointer items-center gap-3 px-3 py-2 font-body text-sm transition-colors duration-micro ease-out ${
              active ? "bg-paper-3 text-ink" : "text-ink-2"
            }`}
          >
            <span
              className={`relative flex h-12 w-8 shrink-0 items-center justify-center overflow-hidden bg-paper-3 ${
                suggestion.kind === "person" ? "rounded-full !h-8" : "rounded"
              }`}
            >
              {image ? (
                <Image
                  src={`${TMDB_PROFILE_BASE_URL}${image}`}
                  alt=""
                  fill
                  sizes="32px"
                  unoptimized
                  className="object-cover"
                />
              ) : (
                <Icon size={14} aria-hidden="true" className="text-muted" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span
                title={label}
                className="block line-clamp-2 font-medium text-ink"
              >
                {label}
              </span>
              <span className="flex flex-wrap gap-x-3 text-xs text-muted tabular-nums">
                {meta.map((part) => (
                  <span key={part}>{part}</span>
                ))}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
