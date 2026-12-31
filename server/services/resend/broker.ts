import { resendDecision } from "./approval.js";
import { signInternalRequest } from "../credentials/InternalRequestAuth.js";
import { AppDatabaseError } from "../app-database/config.js";
import { finishConnection, listDomains, replaceKey, sendMessage, startConnection } from "./provider.js";
import { invalid } from "./connections.js";

type Commands = {
  decision: { projectId: string; userId: string; id: string; decision?: "send" | "skip" };
  replace: { workspaceId: string; userId: string; id: string; key: unknown };
  connect: { workspaceId: string; userId: string; origin: string; projectId?: string; input: Record<string, unknown> };
  callback: { state: string; code: string };
  domains: { projectId: string; userId: string };
  send: { projectId: string; message: unknown; operation: string; version: string };
};
type Results = {
  decision: Awaited<ReturnType<typeof resendDecision>>;
  replace: { id: string };
  connect: { id?: string; url?: string };
  callback: { id: string };
  domains: { domains: { name: string; status: string }[] };
  send: { id: string };
};
type Dispatch = { [K in keyof Commands]: (input: Commands[K]) => Promise<Results[K]> };
export const resendOperations: Dispatch = {
  decision: (q) => resendDecision(q.projectId, q.userId, q.id, q.decision),
  replace: (q) => replaceKey(q.workspaceId, q.userId, q.id, q.key),
  connect: (q) => startConnection(q.workspaceId, q.userId, q.input, q.origin, q.projectId),
  callback: (q) => finishConnection(q.state, q.code),
  domains: (q) => listDomains(q.projectId, q.userId),
  send: (q) => sendMessage(q.projectId, q.message, q.operation, q.version),
};
export async function resendCommand<K extends keyof Commands>(
  name: K,
  input: Commands[K],
): Promise<Results[K]> {
  if (process.env.CREDENTIAL_BROKER_ENABLED !== "true") return resendOperations[name](input);
  const base = process.env.CREDENTIAL_BROKER_INTERNAL_URL?.replace(/\/$/, "");
  if (!base) throw invalid("The Resend credential service is unavailable.");
  const path = "/internal/resend/" + name;
  const body = Buffer.from(JSON.stringify(input));
  const response = await fetch(base + path, {
    method: "POST",
    body,
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: { "Content-Type": "application/json", ...signInternalRequest({ method: "POST", path, body }) },
  });
  const result = await response.json();
  if (!response.ok)
    throw new AppDatabaseError(result.error || "Resend request failed.", "RESEND_ERROR", response.status);
  return result;
}
