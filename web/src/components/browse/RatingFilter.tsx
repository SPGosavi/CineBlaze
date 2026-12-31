"use client";

import Image from "next/image";
import { RATING_PRESETS, type RatingSource } from "@/lib/browse";
import FilterGroup from "./FilterGroup";

export type RatingValues = Partial<Record<RatingSource, number>>;

export interface RatingFilterProps {
  values: RatingValues;
  onChange: (source: RatingSource, value: number | undefined) => void;
  /** Sources to offer; Rotten Tomatoes can be hidden for series. */
  sources?: RatingSource[];
}

/** Minimum-rating pills for TMDB, IMDb and Rotten Tomatoes. */
export default function RatingFilter({
  values,
  onChange,
  sources = ["tmdb", "imdb", "rt"],
}: RatingFilterProps) {
  return (
    <div className="space-y-2">
      {sources.map((source) => {
        const preset = RATING_PRESETS[source];
        return (
          <FilterGroup<number>
            key={source}
            ariaLabel={`Minimum ${preset.label} rating`}
            label={
              <span className="inline-flex items-center gap-1.5">
                <Image
                  src={preset.icon}
                  alt=""
                  width={16}
                  height={16}
                  className="shrink-0"
                />
                {source === "rt" ? "RT" : preset.label}
              </span>
            }
            value={values[source] ?? null}
            onChange={(value) => onChange(source, value ?? undefined)}
            options={[
              { value: null, label: "Any" },
              ...preset.values.map((value) => ({
                value,
                label: preset.format(value),
              })),
            ]}
          />
        );
      })}
    </div>
  );
}
