import { BUMP_FIST_PATH } from "@/lib/bump-brand";
import { cn } from "@/lib/utils";

/**
 * The lockup, transcribed from the reference rather than approximated.
 *
 *   reference app header:  w-9 sm:w-10 · mr-2 sm:mr-3 · text-lg sm:text-xl bold
 *   ours (was):            size-8      · gap-2        · text-lg
 *
 * The mark was a size too small (32px against the reference's 36→40px) and the
 * wordmark never reached the reference's `xl` step. Both are responsive there,
 * and were flat here — which is the whole of the discrepancy. `default` now
 * reproduces the reference header exactly; every header in the product uses it.
 */
const markSizes = {
  sm: "size-7",
  default: "size-9 sm:size-10",
  lg: "size-10",
};

const wordSizes = {
  sm: "text-base",
  default: "text-lg sm:text-xl",
  lg: "text-xl",
};

/**
 * The Bump AI fist, traced from the original brand asset (Web-App/public/logo.png).
 *
 * The mark is an OUTLINE: the paths describe the stroke of the drawing, and the
 * counters (the four knuckle cells, the palm) are holes punched by `evenodd`.
 * It is therefore drawn unfilled, exactly as in the reference — the fill below
 * paints the stroke, not the hand.
 *
 * `currentColor` is the whole point. One shape serves both themes and only its
 * colour changes, driven by `text-fg`: near-black on light, near-white on dark.
 * A raster would have needed a second asset or an invert filter, and neither is
 * token-driven.
 */
export { BUMP_FIST_PATH } from "@/lib/bump-brand";

export function LogoMark({ size = "default", className }: { size?: keyof typeof markSizes; className?: string }) {
  return (
    <svg
      viewBox="0 0 256 256"
      className={cn("shrink-0 text-fg", markSizes[size], className)}
      fill="currentColor"
      fillRule="evenodd"
      aria-hidden
    >
      <path d={BUMP_FIST_PATH} />
    </svg>
  );
}

export function Logo({
  size = "default",
  showWord = true,
  className,
}: {
  size?: keyof typeof markSizes;
  showWord?: boolean;
  className?: string;
}) {
  return (
    // gap-2 → sm:gap-3, matching the reference's mr-2 sm:mr-3.
    <span className={cn("inline-flex items-center gap-2 sm:gap-3", className)}>
      <LogoMark size={size} />
      {showWord && (
        // `font-bold`, no tracking — exactly the reference's cut. `text-fg` is the
        // darkest ink the theme has: near-black (#1C1C1C) on light, and on dark it
        // inverts to near-white, because a dark wordmark on the dark surface would
        // be unreadable. See the note in the summary.
        <span className={cn("font-bold text-fg", wordSizes[size])}>Bump AI</span>
      )}
    </span>
  );
}
