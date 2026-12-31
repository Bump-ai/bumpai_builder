function compactSubject(prompt: string): string {
  const normalized = prompt.trim().replace(/\s+/g, " ");
  if (!normalized) return "your web app";

  const subject = normalized
    .replace(/^(?:please\s+)?(?:create|build|make|design|develop)\s+(?:me\s+)?/i, "")
    .replace(/^an?\s+/i, "")
    .replace(/[.!?]+$/, "")
    .trim();

  return (subject || normalized).slice(0, 140);
}

export const PLAN_INTRO_QUESTION_ID = "project-type";
export const PLAN_INTRO_SKIP = "__skip__";

/** Some model providers put a tool invocation in message text; it is never chat copy. */
export function visiblePlanReply(text: string): string {
  const marker = "<|tool_call|>";
  const start = text.indexOf(marker);
  if (start < 0) {
    const clean = text.trim();
    // Some providers return the same visible text on both sides of a tool call,
    // and content block conversion can concatenate those copies without a marker.
    for (const copies of [3, 2]) {
      if (clean.length < 24 || clean.length % copies !== 0) continue;
      const unit = clean.slice(0, clean.length / copies);
      if (unit.repeat(copies) === clean) return unit.trim();
    }
    return clean;
  }
  const before = text.slice(0, start).trim();
  const end = text.indexOf(marker, start + marker.length);
  const after = end >= 0 ? visiblePlanReply(text.slice(end + marker.length)) : "";
  return before || after;
}

/** Deterministic fallback when the Plan model is unavailable; live routing uses the model. */
export function isConversationalPlanOpener(prompt: string): boolean {
  const normalized = prompt.trim().toLowerCase().replace(/[!?.,]+/g, " ").replace(/\s+/g, " ").trim();
  return /^(?:(?:hey|hi|hello|yo|good morning|good afternoon|good evening)(?: there)?(?: bump(?: ai)?)?(?: can you help me| could you help me| how are you(?: doing)?)?|how are you(?: doing)?|can you help me|could you help me|i need help|help me)$/.test(normalized);
}

/** Recognize common vague requests only for the model-unavailable fallback. */
export function isVaguePlanIntent(prompt: string): boolean {
  const normalized = prompt.trim().toLowerCase().replace(/[!?.,]+/g, " ").replace(/\s+/g, " ").trim();
  return /^(?:(?:i\s+)?(?:want|wanna|would like|need|am trying)\s+to\s+|(?:can|could)\s+(?:you|we)\s+(?:help me\s+to\s+)?|let'?s\s+)?(?:build|create|make|design)\s+(?:me\s+)?(?:something|somethin|anything|a\s+(?:site|website|web\s*app|app|tool|project)|an\s+app)(?:\s+please)?$/.test(normalized);
}

export function needsPlanIntroQuestion(prompt: string): boolean {
  return isConversationalPlanOpener(prompt) || isVaguePlanIntent(prompt);
}

export function planIntroGreeting(name?: string): string {
  const firstName = name?.trim().split(/\s+/)[0]?.replace(/[^\p{L}\p{N}'-]/gu, "").slice(0, 32);
  return `Hey${firstName ? ` ${firstName}` : ""}! What would you like to build?`;
}

export const planVagueBuildReply = "Absolutely — I can help you build something. Choose a starting point below or describe your idea in your own words. Then I’ll ask a few focused questions and put together a plan.";

export const planIntroSkippedReply = "No problem — tell me in a sentence or two what you have in mind. A site, an app, a tool, or anything else is fine, and I’ll put together a plan for it.";

/** Stable copy used by both the live event and refresh-history fallback. */
export function planningAcknowledgement(prompt: string): string {
  return `I’ll help you plan ${compactSubject(prompt)}. Answer a few questions so I can shape the pages, content, design, and interactions around what you need.`;
}
