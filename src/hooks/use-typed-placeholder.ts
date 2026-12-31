"use client";

import * as React from "react";

/**
 * Shared typewriter placeholder for the Bump AI prompt composers — the landing
 * hero (docs/pages/website/landing.md: HeroSection's "animated typewriter
 * placeholder cycling through 8 example prompts") and the dashboard AppPrompt
 * (docs/pages/web-app/dashboard.md). Both surfaces consume this one hook, so the
 * behaviour is identical across the product.
 *
 * Behaviour:
 *  - On the very first load the WHOLE documented sentence types out — the fixed
 *    lead-in included, one character at a time.
 *  - Once that intro has played the lead-in is never re-typed. Erasing floors at
 *    the lead-in, so from then on only the example erases and re-types.
 *  - It stops the instant the user types, and resumes — examples only, never the
 *    full-sentence intro — when the field is emptied again.
 *
 * Note: because the fixed lead-in must itself type in, the first frame is empty
 * by definition; the intro therefore starts promptly (INTRO_MS) so the composer
 * fills in immediately rather than sitting blank.
 *
 * It only ever derives the `placeholder` string, so it can never touch the
 * user's value. No dependencies; a single self-cancelling setTimeout chain.
 */

/** The fixed lead-in. Types once during the intro, then stays put forever. */
const PROMPT_PREFIX = "Describe the app you want to build… (e.g. ‘";
/** Closes the example; rotates out with it. */
const PROMPT_SUFFIX = "’)";

/**
 * The rotating ideas. The first is the example the docs spell out verbatim, so
 * the intro types the documented placeholder exactly; the rest widen the range
 * of app types. Copy only — no new controls.
 */
const PROMPT_EXAMPLES = [
  "A fitness tracking app with workout plans and progress charts",
  "An AI study planner that turns a syllabus into a weekly schedule",
  "A restaurant reservation platform with online ordering",
  "A CRM for real estate agents with a deal pipeline",
  "A habit tracker with streaks, reminders, and weekly insights",
  "An inventory manager for small businesses with low-stock alerts",
  "A travel itinerary planner with AI-powered recommendations",
  "A team project workspace with tasks, docs, and timelines",
] as const;

const sentenceFor = (i: number) => `${PROMPT_PREFIX}${PROMPT_EXAMPLES[i]}${PROMPT_SUFFIX}`;

// Calm cadence. Erasing outpaces typing — "exits are faster than enters"
// (design_system §8.1).
const TYPE_MS = 42;
const ERASE_MS = 22;
const HOLD_MS = 1900;
const GAP_MS = 450;
/** Kept short so the composer fills in right away on first paint. */
const INTRO_MS = 250;
const RESUME_MS = 900;

/**
 * Module-scoped on purpose: the full-sentence intro plays exactly once per page
 * load. It is not replayed when the field is cleared, nor when the other
 * composer mounts after a client-side navigation between `/` and `/dashboard`.
 * A real reload is a genuine "first load" and plays it again.
 */
let introPlayed = false;

export function useTypedPlaceholder(active: boolean): string {
  const [text, setText] = React.useState("");
  const indexRef = React.useRef(0);

  React.useEffect(() => {
    // The user is typing (or a build is running): stand down and hold position.
    if (!active) return;

    // Reduced motion: show the documented sentence outright, never animate.
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      introPlayed = true;
      setText(sentenceFor(indexRef.current));
      return;
    }

    // Erasing floors at the lead-in — this is what keeps the fixed part static
    // once the intro has typed it.
    const floor = PROMPT_PREFIX.length;

    // First load types the whole sentence from nothing; every later run starts
    // with the lead-in already on screen and only works the example.
    let n = introPlayed ? floor : 0;
    let phase: "typing" | "holding" | "erasing" = "typing";
    let full = sentenceFor(indexRef.current);

    setText(full.slice(0, n));

    let timer: ReturnType<typeof setTimeout>;

    const tick = () => {
      if (phase === "typing") {
        n += 1;
        setText(full.slice(0, n));
        if (n >= full.length) {
          introPlayed = true;
          phase = "holding";
          timer = setTimeout(tick, HOLD_MS);
          return;
        }
        timer = setTimeout(tick, TYPE_MS);
        return;
      }

      if (phase === "holding") {
        phase = "erasing";
        timer = setTimeout(tick, ERASE_MS);
        return;
      }

      n -= 1;
      setText(full.slice(0, Math.max(n, floor)));
      if (n <= floor) {
        n = floor;
        phase = "typing";
        indexRef.current = (indexRef.current + 1) % PROMPT_EXAMPLES.length;
        full = sentenceFor(indexRef.current);
        timer = setTimeout(tick, GAP_MS);
        return;
      }
      timer = setTimeout(tick, ERASE_MS);
    };

    timer = setTimeout(tick, introPlayed ? RESUME_MS : INTRO_MS);
    return () => clearTimeout(timer);
  }, [active]);

  return text;
}
