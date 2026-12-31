import { ResendAccount, ResendLink, ResendSendApproval } from "../../models/Resend.mongoose.js";
import { checkedMessage, sendApprovedEmail } from "./provider.js";
import { denied, invalid, requireMember, visible } from "./connections.js";
import { reserveEmail } from "../app-auth/email.js";
import { recordResendActivity } from "./activity.js";

export async function requestResendSend(
  projectId: string,
  workspaceId: string,
  userId: string,
  accountId: string,
  input: unknown,
) {
  const message = checkedMessage(input);
  if (message.html)
    throw invalid(
      "Use a plain-text email for a chat send so the recipient and complete contents can be reviewed.",
    );
  await requireMember(workspaceId, userId);
  const account = await ResendAccount.findOne({ _id: accountId, ...visible(workspaceId, userId) }).lean();
  if (!account || !(await ResendLink.exists({ _id: projectId, workspaceId, accountId }))) throw denied();
  const request = await ResendSendApproval.create({
    projectId,
    workspaceId,
    userId,
    accountId,
    message,
    expiresAt: new Date(Date.now() + 30 * 60000),
  });
  return {
    success: false,
    status: "awaiting_user",
    connectorRequest: {
      kind: "resend-approval",
      id: String(request._id),
      connectionId: accountId,
      name: "Resend",
      description: "Review the email before sending it through your connected Resend account.",
    },
    instructions:
      "Wait for the owner to review the recipient and message. The approval sends this message once.",
  };
}
export async function resendDecision(
  projectId: string,
  userId: string,
  id: string,
  decision?: "send" | "skip",
) {
  if (!/^[a-f0-9]{24}$/.test(id)) throw denied();
  const filter = { _id: id, projectId, userId, expiresAt: { $gt: new Date() } };
  const row = await ResendSendApproval.findOne(filter).select("+message").lean();
  if (!row) throw denied();
  await requireMember(row.workspaceId, userId);
  if (!decision || row.status !== "pending")
    return {
      status: row.status,
      message: row.status === "pending" ? row.message : undefined,
      receipt: row.receipt,
    };
  if (decision !== "send" && decision !== "skip") throw invalid("Choose Send or Skip.");
  const claimed = await ResendSendApproval.updateOne(
    { ...filter, status: "pending" },
    { $set: { status: decision === "send" ? "sending" : "skipped" } },
  );
  if (!claimed.modifiedCount) throw invalid("This approval has already been handled.");
  if (decision === "skip") {
    await recordResendActivity(projectId, row.accountId, "Chat", "Review email", "Cancelled");
    return { status: "skipped" };
  }
  try {
    await reserveEmail("resend-chat:" + projectId, 200);
    const receipt = await sendApprovedEmail(projectId, userId, row.accountId, row.message, id);
    await ResendSendApproval.updateOne(filter, { $set: { status: "accepted", receipt: receipt.id } });
    return { status: "accepted", receipt: receipt.id };
  } catch (e) {
    await ResendSendApproval.updateOne(filter, { $set: { status: "unconfirmed" } });
    throw e;
  }
}
