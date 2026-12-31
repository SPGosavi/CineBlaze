"use client";

import type {
  SearchMode,
  Suggestion,
  SuggestResponse,
} from "@cineblaze/shared";
import { useEffect, useRef, useState } from "react";
import Form from "next/form";
import { useRouter } from "next/navigation";
import { useFormStatus } from "react-dom";
import { Clapperboard, Flame, Search } from "lucide-react";
import Button from "@/components/ui/Button";
import api from "@/lib/api";
import SearchSuggestions, {
  SUGGESTION_LIST_ID,
  suggestionHref,
  suggestionOptionId,
} from "./SearchSuggestions";

const SUGGEST_DEBOUNCE_MS = 250;
const SUGGEST_MIN_CHARS = 2;

const SEARCH_MODE_META = [
  {
    mode: "ai",
    label: "Describe it",
    Icon: Clapperboard,
    placeholder: "e.g. A noir detective movie set in 2049...",
    hint: "Describe a plot, a scene, or a vibe.",
    submitLabel: "Find",
    inputPadding: "pr-20",
  },
  {
    mode: "direct",
    label: "Find a title",
    Icon: Search,
    placeholder: "e.g. Inception",
    hint: "Search directly by title name.",
    submitLabel: "Search",
    inputPadding: "pr-24",
  },
  {
    mode: "recommend",
    label: "Recommend me",
    Icon: Flame,
    placeholder: "What are you in the mood for?",
    hint: "Share a mood, genre, language, or era.",
    submitLabel: "Recommend",
    inputPadding: "pr-28 sm:pr-32",
  },
] as const;

function SubmitButton({ label }: { label: string }) {
  const { pending } = useFormStatus();

  return (
    <Button
      type="submit"
      variant="ember"
      size="app"
      isLoading={pending}
      disabled={pending}
      className="h-9 text-xs sm:text-sm whitespace-nowrap"
    >
      {label}
    </Button>
  );
}

export interface SearchBarProps {
  /** Prefills the box when returning to a results page. */
  defaultQuery?: string;
  autoFocus?: boolean;
  defaultMode?: SearchMode;
  /** Keeps conversational refinements URL-stable across submissions. */
  defaultRefinements?: string[];
}

export default function SearchBar({
  defaultQuery = "",
  autoFocus = false,
  defaultMode = "ai",
  defaultRefinements = [],
}: SearchBarProps) {
  const [mode, setMode] = useState<SearchMode>(defaultMode);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestRef = useRef<AbortController | null>(null);

  // "/" focuses the search box from anywhere outside a text field.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      ) {
        return;
      }
      event.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      requestRef.current?.abort();
    },
    []
  );

  const closeSuggestions = () => {
    setOpen(false);
    setActiveIndex(-1);
  };

  const requestSuggestions = (value: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    requestRef.current?.abort();
    const query = value.trim();
    if (mode !== "direct" || query.length < SUGGEST_MIN_CHARS) {
      setSuggestions([]);
      closeSuggestions();
      return;
    }
    timerRef.current = setTimeout(async () => {
      const controller = new AbortController();
      requestRef.current = controller;
      try {
        const { data } = await api.get<SuggestResponse>("/suggest", {
          params: { q: query },
          signal: controller.signal,
        });
        setSuggestions(data.suggestions ?? []);
        setActiveIndex(-1);
        setOpen(true);
      } catch {
        // Typeahead is optional; a failure just means no dropdown.
      }
    }, SUGGEST_DEBOUNCE_MS);
  };

  const selectSuggestion = (suggestion: Suggestion) => {
    closeSuggestions();
    router.push(suggestionHref(suggestion));
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    const visible = open && suggestions.length > 0;
    if (event.key === "Escape" && visible) {
      event.preventDefault();
      closeSuggestions();
    } else if (event.key === "ArrowDown" && suggestions.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((i) => (i + 1) % suggestions.length);
    } else if (event.key === "ArrowUp" && visible) {
      event.preventDefault();
      setActiveIndex((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
    } else if (event.key === "Enter" && visible && activeIndex >= 0) {
      event.preventDefault();
      selectSuggestion(suggestions[activeIndex]);
    }
  };

  const showSuggestions = mode === "direct" && open && suggestions.length > 0;

  const currentMeta =
    SEARCH_MODE_META.find((m) => m.mode === mode) || SEARCH_MODE_META[0];

  return (
    <Form action="/search" className="relative mx-auto w-full max-w-2xl">
      <input type="hidden" name="mode" value={mode} />
      {defaultRefinements.map((refinement) => (
        <input key={refinement} type="hidden" name="r" value={refinement} />
      ))}

      {/* Mode Selector Segmented Control */}
      <div className="mb-4 flex w-full justify-center">
        <div
          role="tablist"
          aria-label="Search mode"
          className="flex max-w-full gap-1 rounded-button border border-rule bg-paper-2 p-1"
        >
          {SEARCH_MODE_META.map((meta) => {
            const isActive = mode === meta.mode;
            return (
              <button
                key={meta.mode}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-label={meta.label}
                title={meta.label}
                onClick={() => {
                  setMode(meta.mode);
                  setSuggestions([]);
                  closeSuggestions();
                }}
                className={`inline-flex min-h-[36px] min-w-[44px] items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-3 py-1.5 sm:px-3.5 font-body text-xs sm:text-sm font-medium transition-colors duration-short ease-out focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2 active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-55 ${
                  isActive
                    ? "bg-accent text-accent-ink shadow-sm"
                    : "text-muted hover:text-ink hover:bg-paper-3"
                }`}
              >
                <meta.Icon
                  size={15}
                  aria-hidden="true"
                  className={isActive ? "text-accent-ink" : "text-muted"}
                />
                <span className="hidden sm:inline">{meta.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Search Input Line */}
      <div className="relative w-full">
        <label htmlFor="q" className="sr-only">
          {currentMeta.hint}
        </label>
        <Search
          aria-hidden="true"
          size={18}
          className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted"
        />
        <input
          ref={inputRef}
          id="q"
          name="q"
          type="search"
          required
          defaultValue={defaultQuery}
          autoFocus={autoFocus}
          placeholder={currentMeta.placeholder}
          autoComplete="off"
          role={mode === "direct" ? "combobox" : undefined}
          aria-autocomplete={mode === "direct" ? "list" : undefined}
          aria-expanded={mode === "direct" ? showSuggestions : undefined}
          aria-controls={showSuggestions ? SUGGESTION_LIST_ID : undefined}
          aria-activedescendant={
            showSuggestions && activeIndex >= 0
              ? suggestionOptionId(activeIndex)
              : undefined
          }
          onChange={(event) => requestSuggestions(event.target.value)}
          onKeyDown={onInputKeyDown}
          onBlur={closeSuggestions}
          onFocus={() => suggestions.length > 0 && setOpen(true)}
          className={`block w-full h-12 rounded-button border border-muted bg-paper pl-10 sm:pl-11 ${currentMeta.inputPadding} text-ellipsis font-body text-sm text-ink placeholder:text-muted hover:border-ink-2 focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-[-2px] transition-colors duration-short ease-out`}
        />
        <div className="absolute right-1.5 top-1/2 -translate-y-1/2">
          <SubmitButton label={currentMeta.submitLabel} />
        </div>
        {showSuggestions && (
          <SearchSuggestions
            suggestions={suggestions}
            activeIndex={activeIndex}
            onSelect={selectSuggestion}
            onHover={setActiveIndex}
          />
        )}
      </div>

      <p className="mt-2 text-center font-body text-xs text-muted">
        {currentMeta.hint}
        <span className="hidden md:inline">
          {" "}
          Press{" "}
          <kbd className="rounded-badge border border-rule bg-paper-2 px-1 font-outlier text-xs">
            /
          </kbd>{" "}
          to search.
        </span>
      </p>
    </Form>
  );
}
