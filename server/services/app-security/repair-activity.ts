/** Never turn an unsuccessful tool response into a reassuring activity label. */
export function securityRepairActivity(
  tool: string,
  content: unknown,
): string | null {
  if (tool !== "get_app_security_findings" && tool !== "manage_app_security_finding") return null;
  try {
    const result = (typeof content === "string" ? JSON.parse(content) : content) as Record<string, unknown> | null;
    if (result?.success !== true) return null;
    if (tool === "get_app_security_findings") return "Loaded the selected security findings";
    if (result.finding) return "Reviewed evidence for a finding";
    if (result.outcome === "reported_fixed") return "Recorded a proposed fix";
    if (result.outcome === "unresolved") return "Marked a finding as unresolved";
    if (result.outcome === "not_applicable") return "Recorded why a finding does not apply";
    return "Updated a security finding";
  } catch {
    return null;
  }
}
