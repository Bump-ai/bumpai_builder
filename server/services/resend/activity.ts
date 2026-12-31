import { ResendAccount, ResendActivity } from "../../models/Resend.mongoose.js";
import { requireMember, visible } from "./connections.js";
import type { ResendActivityRow } from "../../../src/lib/builder/resend.js";

export async function recordResendActivity(
  projectId: string, accountId: string, source: ResendActivityRow["source"],
  operation: string, outcome: ResendActivityRow["outcome"], started?: number,
) {
  // Failure to write telemetry must never turn a successful send into a retry.
  try {
    await ResendActivity.create({ projectId, accountId, source, operation, outcome,
      duration: started === undefined ? undefined : Math.max(0, Date.now() - started) });
  } catch { console.warn("Resend activity could not be recorded"); }
}

export async function projectResendActivity(projectId: string, workspaceId: string, userId: string, days: number) {
  await requireMember(workspaceId, userId);
  const accounts = await ResendAccount.find(visible(workspaceId, userId)).select("name").lean();
  const names = new Map(accounts.map(account => [String(account._id), account.name]));
  const records = await ResendActivity.find({ projectId, accountId: { $in: [...names.keys()] },
    at: { $gte: new Date(Date.now() - days * 86400000) } }).sort({ at: -1 }).limit(501).lean();
  return { truncated: records.length > 500, rows: records.slice(0, 500).map(row => ({
    id: String(row._id), accountId: row.accountId, name: names.get(row.accountId), at: row.at,
    source: row.source, operation: row.operation, outcome: row.outcome, duration: row.duration,
  })) };
}
