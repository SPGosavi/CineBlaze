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
 * The pills wrap so every option stays visible on narrow screens; the label
 * sits above them on phones and beside them from `sm` up.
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
    <div
      className={`flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:gap-3 ${className}`}
    >
      <Label
        as="span"
        size="xs"
        className="inline-flex shrink-0 items-center sm:min-h-[32px] sm:w-24"
      >
        {label}
      </Label>
      <div
        role="radiogroup"
        aria-label={
          ariaLabel ?? (typeof label === "string" ? label : undefined)
        }
        className="flex min-w-0 flex-wrap gap-2"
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
              className="shrink-0"
            >
              {option.label}
            </Pill>
          );
        })}
      </div>
    </div>
  );
}
