"use client";

import Pill from "@/components/ui/Pill";
import Label from "@/components/ui/Label";

export interface FilterOption<T extends string | number> {
  value: T | null;
  label: string;
  disabled?: boolean;
  title?: string;
}

export interface FilterGroupProps<T extends string | number> {
  label: React.ReactNode;
  /** Accessible name when `label` is not plain text. */
  ariaLabel?: string;
  options: FilterOption<T>[];
  value: T | null | undefined;
  onChange: (value: T | null) => void;
  className?: string;
}

/**
 * A labelled single-choice row of pills with radio-group semantics.
 *
 * Scrolls horizontally on narrow screens instead of wrapping, so a long
 * decade list does not push the results below the fold.
 */
export default function FilterGroup<T extends string | number>({
  label,
  ariaLabel,
  options,
  value,
  onChange,
  className = "",
}: FilterGroupProps<T>) {
  const current = value ?? null;
  return (
    <div className={`flex min-w-0 items-center gap-3 ${className}`}>
      <Label as="span" size="xs" className="w-24 shrink-0">
        {label}
      </Label>
      <div
        role="radiogroup"
        aria-label={
          ariaLabel ?? (typeof label === "string" ? label : undefined)
        }
        className="-mx-1 flex min-w-0 snap-x gap-1.5 overflow-x-auto px-1 py-1 [scrollbar-width:none]"
      >
        {options.map((option) => {
          const checked = option.value === current;
          return (
            <Pill
              key={String(option.value)}
              size="sm"
              shape="soft"
              role="radio"
              aria-checked={checked}
              selected={checked}
              disabled={option.disabled}
              title={option.title}
              onClick={() => onChange(option.value)}
              className="shrink-0 snap-start"
            >
              {option.label}
            </Pill>
          );
        })}
      </div>
    </div>
  );
}
