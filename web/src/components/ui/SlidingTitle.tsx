"use client";

import { useState, useRef, useEffect, useCallback, memo } from "react";
import Link from "next/link";

export interface SlidingTitleProps {
  text: string;
  href?: string;
  className?: string;
  as?: "h3" | "h4" | "p" | "span" | "div";
  isRevealed?: boolean;
}

/**
 * Sliding title that scrolls via marquee animation ONLY if the text
 * does not fit in its container. Fits stay completely static. With reduced
 * motion, an overflowing title wraps to show in full instead of sliding.
 */
function SlidingTitle({
  text,
  href,
  className = "",
  as: Component = "span",
  isRevealed = false,
}: SlidingTitleProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLElement | null>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);

  const checkOverflow = useCallback(() => {
    if (textRef.current && containerRef.current) {
      const containerWidth = containerRef.current.clientWidth;
      if (containerWidth > 0) {
        // scrollWidth > clientWidth + 1 indicates truncation
        const overflows = textRef.current.scrollWidth > containerWidth + 1;
        setIsOverflowing(overflows);
      }
    }
  }, []);

  useEffect(() => {
    checkOverflow();
    window.addEventListener("resize", checkOverflow);
    if (typeof document !== "undefined" && document.fonts) {
      document.fonts.ready.then(checkOverflow);
    }
    return () => window.removeEventListener("resize", checkOverflow);
  }, [checkOverflow, text]);

  const handleMouseEnter = () => {
    if (!isOverflowing) {
      checkOverflow();
    }
  };

  const hiddenClass = isOverflowing
    ? isRevealed
      ? "motion-safe:hidden motion-reduce:whitespace-normal"
      : "motion-safe:group-hover:hidden motion-safe:group-focus-within:hidden motion-reduce:group-hover:whitespace-normal motion-reduce:group-focus-within:whitespace-normal"
    : "";

  return (
    <div
      ref={containerRef}
      onMouseEnter={handleMouseEnter}
      className={`relative w-full overflow-hidden ${
        isOverflowing
          ? "[mask-image:linear-gradient(to_right,black_90%,transparent)]"
          : ""
      }`}
    >
      {/* Static text with truncate */}
      {href ? (
        <Link
          href={href}
          className="block w-full rounded-badge transition-colors duration-short ease-out focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-1"
        >
          <Component
            ref={(node: HTMLElement | null) => {
              textRef.current = node;
            }}
            className={`block truncate ${hiddenClass} font-body ${className}`}
            title={text}
          >
            {text}
          </Component>
        </Link>
      ) : (
        <Component
          ref={(node: HTMLElement | null) => {
            textRef.current = node;
          }}
          className={`block truncate ${hiddenClass} ${className}`}
          title={text}
        >
          {text}
        </Component>
      )}

      {/* Marquee sliding text ONLY when the title actually overflows */}
      {isOverflowing && (
        <div
          className={`w-max ${
            isRevealed
              ? "hidden motion-safe:flex motion-safe:animate-marquee-title"
              : "hidden motion-safe:group-hover:flex motion-safe:group-hover:animate-marquee-title motion-safe:group-focus-within:flex motion-safe:group-focus-within:animate-marquee-title"
          }`}
          aria-hidden="true"
        >
          {href ? (
            <>
              <Link href={href} tabIndex={-1}>
                <Component className={`shrink-0 pr-8 font-body ${className}`}>
                  {text}
                </Component>
              </Link>
              <Link href={href} tabIndex={-1}>
                <Component className={`shrink-0 pr-8 font-body ${className}`}>
                  {text}
                </Component>
              </Link>
            </>
          ) : (
            <>
              <Component className={`shrink-0 pr-8 ${className}`}>
                {text}
              </Component>
              <Component className={`shrink-0 pr-8 ${className}`}>
                {text}
              </Component>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default memo(SlidingTitle);
