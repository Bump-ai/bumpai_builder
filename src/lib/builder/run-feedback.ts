export const feedbackReasons = [
  { id: "design", label: "Design needs work" },
  { id: "functionality", label: "Something is broken" },
  { id: "context", label: "Missed my instructions" },
  { id: "communication", label: "Response wasn't clear" },
  { id: "other", label: "Something else" },
] as const;

export type FeedbackReason = typeof feedbackReasons[number]["id"];
export type RunFeedbackInput = {
  feedback: "like" | "dislike" | null;
  reasons?: FeedbackReason[];
  comment?: string;
};

export function parseRunFeedback(input: unknown): RunFeedbackInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid feedback.");
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some(key => !["feedback", "reasons", "comment"].includes(key))) throw new Error("Invalid feedback fields.");
  if (value.feedback !== null && value.feedback !== "like" && value.feedback !== "dislike") throw new Error("Choose like or dislike.");
  if (value.reasons !== undefined && (!Array.isArray(value.reasons) || value.reasons.length > feedbackReasons.length ||
    value.reasons.some(reason => !feedbackReasons.some(item => item.id === reason)))) throw new Error("Choose a valid feedback reason.");
  if (value.comment !== undefined && (typeof value.comment !== "string" || value.comment.length > 2000)) throw new Error("Feedback must be 2,000 characters or fewer.");
  const reasons = [...new Set((value.reasons || []) as FeedbackReason[])];
  const comment = typeof value.comment === "string" ? value.comment.trim() : "";
  if (value.feedback !== "dislike" && (reasons.length || comment)) throw new Error("Reasons are only used for a dislike.");
  return { feedback: value.feedback, reasons, comment };
}
