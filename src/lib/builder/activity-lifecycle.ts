import type { BuilderActivity, ChatMessage } from "../../types/builder";

const isPublishActivity = (message: ChatMessage) =>
  message.kind === "activity" && message.activity?.tool === "publish_internal";

const isPendingActivity = (message: ChatMessage) =>
  message.kind === "activity" &&
  (message.activity?.status === "running" || message.activity?.status === "pending");

const missingFailureDetail = "The request failed before verification finished.";

/** A failed compile attempt can still be followed by source repairs in this request. */
export function buildActivityForRequest(activity: BuilderActivity, active: boolean): BuilderActivity {
  if (!active || activity.tool !== "build_project" || activity.status !== "failed" ||
    !/\bCompile Failed\b/i.test(activity.detail || "")) return activity;
  return { ...activity, status: "running", label: "Fixing build errors", repairing: true };
}

/** End request activity without replacing an explicit, more useful failure. */
export function settleRequestActivities(
  messages: ChatMessage[],
  requestId: string | undefined,
  outcome: "failed" | "cancelled",
  detail?: string,
): ChatMessage[] {
  return messages.map((message) => {
    if (requestId && message.requestId && message.requestId !== requestId) return message;
    // request_status may arrive before the detailed terminal error.
    if (outcome === "failed" && detail && message.activity?.status === "failed" &&
      (!message.activity.detail || message.activity.detail === missingFailureDetail)) {
      return { ...message, isStreaming: false, activity: { ...message.activity, detail } };
    }
    if (!isPendingActivity(message) || !message.activity) {
      return message.isStreaming ? { ...message, isStreaming: false } : message;
    }
    const publishing = isPublishActivity(message);
    return {
      ...message,
      isStreaming: false,
      activity: {
        ...message.activity,
        status: outcome,
        repairing: undefined,
        label: outcome === "failed"
          ? publishing ? "Cloud preview update failed" : "Build failed"
          : publishing ? "Cloud preview update stopped" : "Build stopped",
        detail: (outcome === "failed" && message.activity.repairing ? message.activity.detail : undefined) ||
          detail || (outcome === "failed" ? missingFailureDetail : "The request stopped before verification finished."),
      },
    };
  });
}

/** A historical in-progress row is not evidence that a request is still live. */
export function settleInactiveActivities(
  messages: ChatMessage[],
  activeRequestId?: string,
): ChatMessage[] {
  return messages.map((message) => {
    if (activeRequestId && message.requestId === activeRequestId && message.kind === "activity" && message.activity) {
      return { ...message, activity: buildActivityForRequest(message.activity, true) };
    }
    if (!isPendingActivity(message) || !message.activity) return message;
    if (message.activity.repairing) return settleRequestActivities([message], undefined, "failed")[0];
    return { ...message, isStreaming: false, activity: { ...message.activity, status: "unknown",
      label: isPublishActivity(message) ? "Cloud preview status unavailable" : "Build status unavailable" } };
  });
}

/**
 * Remove transient successful uploads while retaining failures from earlier
 * requests. A failed upload must not leave the user with a spinner.
 */
export function settleInternalPublishActivities(
  messages: ChatMessage[],
  success: boolean,
  requestId?: string,
): ChatMessage[] {
  const belongsToUpload = (message: ChatMessage) =>
    isPublishActivity(message) && (!requestId || !message.requestId || message.requestId === requestId);
  if (success) return messages.filter((message) =>
    !belongsToUpload(message) || message.activity?.status === "failed" || message.activity?.status === "cancelled",
  );

  return messages.map((message) =>
    belongsToUpload(message) && isPendingActivity(message) && message.activity
      ? {
          ...message,
          activity: {
            ...message.activity,
            status: "failed" as const,
            label: "Cloud preview update failed",
            detail: "Cloud preview upload failed. The last successful preview is still available.",
          },
        }
      : message,
  );
}
