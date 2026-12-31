"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps {
  id?: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  /** Accessible name when no visible <label> points at `id`. */
  ariaLabel?: string;
  /** Id of the visible label element. */
  labelledBy?: string;
  className?: string;
}

/**
 * Single-choice dropdown drawn in the app's own styles.
 *
 * A native <select> hands its option list to the operating system, which
 * draws it with a system font, square corners and a bright blue highlight
 * that clash with the dark theme. This keeps the same keyboard behaviour
 * (arrows, Home/End, type-to-jump, Enter/Space, Escape) using the ARIA
 * listbox pattern.
 */
export default function Select({
  id,
  value,
  options,
  onChange,
  ariaLabel,
  labelledBy,
  className = "",
}: SelectProps) {
  const autoId = useId();
  const buttonId = id ?? `select-${autoId}`;
  const listId = `${buttonId}-listbox`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const typeahead = useRef({ text: "", at: 0 });

  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value)
  );
  const selected = options[selectedIndex];

  const openList = (index = selectedIndex) => {
    setActive(index);
    setOpen(true);
  };

  const close = (focusButton = true) => {
    setOpen(false);
    if (focusButton) buttonRef.current?.focus();
  };

  const choose = (index: number) => {
    const option = options[index];
    if (option && option.value !== value) onChange(option.value);
    close();
  };

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  // Focus the list when it opens and keep the active option in view.
  useEffect(() => {
    if (!open) return;
    listRef.current?.focus();
    const option = listRef.current?.children[active] as HTMLElement | undefined;
    option?.scrollIntoView?.({ block: "nearest" });
  }, [open, active]);

  const jumpTo = (key: string, now: number) => {
    const state = typeahead.current;
    state.text = now - state.at > 600 ? key : state.text + key;
    state.at = now;
    const match = options.findIndex((o) =>
      o.label.toLowerCase().startsWith(state.text.toLowerCase())
    );
    if (match >= 0) setActive(match);
  };

  const onButtonKeyDown = (event: React.KeyboardEvent) => {
    if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
      event.preventDefault();
      openList();
    }
  };

  const onListKeyDown = (event: React.KeyboardEvent) => {
    const last = options.length - 1;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActive((i) => Math.min(last, i + 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        setActive((i) => Math.max(0, i - 1));
        break;
      case "Home":
        event.preventDefault();
        setActive(0);
        break;
      case "End":
        event.preventDefault();
        setActive(last);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        choose(active);
        break;
      case "Escape":
        event.preventDefault();
        close();
        break;
      case "Tab":
        close(false);
        break;
      default:
        if (event.key.length === 1 && /\S/.test(event.key))
          jumpTo(event.key, event.timeStamp);
    }
  };

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        ref={buttonRef}
        id={buttonId}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={ariaLabel}
        aria-labelledby={labelledBy ? `${labelledBy} ${buttonId}` : undefined}
        onClick={() => (open ? close() : openList())}
        onKeyDown={onButtonKeyDown}
        className={`inline-flex h-9 w-full min-w-[168px] items-center justify-between gap-2 rounded-control border bg-paper px-3 font-body text-sm text-ink transition-colors duration-short hover:border-muted focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2 ${
          open ? "border-muted" : "border-rule"
        }`}
      >
        <span className="truncate">{selected?.label}</span>
        <ChevronDown
          size={16}
          aria-hidden="true"
          className={`shrink-0 text-muted transition-transform duration-short ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-labelledby={labelledBy ?? buttonId}
          aria-activedescendant={`${listId}-${active}`}
          onKeyDown={onListKeyDown}
          className="absolute left-0 top-full z-30 mt-1.5 max-h-72 w-full min-w-[200px] overflow-y-auto rounded-control border border-rule bg-paper-2 p-1 shadow-card focus:outline-none [scrollbar-width:thin]"
        >
          {options.map((option, index) => {
            const isSelected = option.value === value;
            const isActive = index === active;
            return (
              <li
                key={option.value}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => setActive(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(index)}
                className={`flex cursor-pointer items-center justify-between gap-3 rounded-[6px] px-2.5 py-1.5 font-body text-sm ${
                  isActive ? "bg-paper-3 text-ink" : "text-ink-2"
                } ${isSelected ? "font-medium text-ink" : ""}`}
              >
                <span className="truncate">{option.label}</span>
                {isSelected && (
                  <Check
                    size={14}
                    aria-hidden="true"
                    className="shrink-0 text-accent"
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
