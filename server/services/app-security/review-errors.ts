/** Only fixed messages cross the reviewer boundary; provider bodies may contain secrets/source. */
export class SecurityReviewError extends Error {
  constructor(
    public readonly code: "empty" | "truncated" | "format" | "size" | "report",
  ) {
    super(`Security reviewer: ${code}`);
    this.name = "SecurityReviewError";
  }
}
export function securityReviewFailureDetail(error: unknown): string {
  const suffix =
    " No security pass is claimed; the website build result is unchanged.";
  if (error instanceof SecurityReviewError) {
    const messages = {
      empty:
        "The selected reviewer returned no final report text. Retry or choose another supported model; reasoning text is not treated as a report.",
      truncated:
        "The selected reviewer reached its output limit before finishing the report. Retry with another supported model or a smaller app review.",
      format:
        "The selected reviewer returned invalid JSON. Retry or choose another supported model.",
      size: "The reviewer response exceeded the bounded report size. No oversized report was accepted.",
      report:
        "The reviewer returned a report with invalid findings or fixture references. No invalid report was accepted.",
    };
    return messages[error.code] + suffix;
  }
  const status = Number((error as any)?.status ?? (error as any)?.statusCode);
  if (
    [
      "Invalid security review response",
      "Invalid security finding",
      "Finding refers to unreviewed source",
      "Invalid finding source location",
      "Finding refers to another table",
      "Invalid proposed policy fixtures",
    ].includes((error as any)?.message)
  )
    return (
      "The reviewer returned a report with invalid findings or fixture references. No invalid report was accepted." +
      suffix
    );
  if (status === 401 || status === 403)
    return (
      "The selected reviewer could not authenticate or access this model. Check the selected connected key and provider/model access." +
      suffix
    );
  if (status === 429)
    return (
      "The selected reviewer provider rate-limited this request. Wait before retrying or select another supported model/key." +
      suffix
    );
  if (["AbortError", "TimeoutError"].includes(String((error as any)?.name)))
    return (
      "The selected reviewer did not finish within the scan deadline. Retry or choose another supported model." +
      suffix
    );
  return (
    "The selected reviewer could not complete a valid bounded report. Check provider availability and retry; no provider body or reasoning is included in this diagnostic." +
    suffix
  );
}
