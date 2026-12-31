import express from "express";
import { createHash, randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { AppDatabaseError } from "../services/app-database/config.js";
import { ResendAccount, ResendLink } from "../models/Resend.mongoose.js";
import { getAppOrigin } from "../utils/appOrigin.js";
import {
  connectionDetails,
  denied,
  linkResend,
  requireMember,
  resendState,
} from "../services/resend/connections.js";
import { callbackPath, clientPath } from "../services/resend/provider.js";
import { resendCommand, resendOperations } from "../services/resend/broker.js";
import { projectResendActivity } from "../services/resend/activity.js";

const route =
  (handler: (req: express.Request, res: express.Response) => Promise<unknown>): express.RequestHandler =>
  async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      await handler(req, res);
    } catch (e) {
      res.status(e instanceof AppDatabaseError ? e.statusCode : 503).json({
        error:
          e instanceof AppDatabaseError
            ? e.message
            : "The Resend connection service is unavailable. Try again.",
      });
    }
  };
export const resendInternal = express.Router();
resendInternal.post(
  "/:operation",
  route(async (req, res) => {
    const operation = String(req.params.operation) as keyof typeof resendOperations;
    if (!Object.hasOwn(resendOperations, operation)) throw denied();
    return res.json(await resendOperations[operation](req.body));
  }),
);

const cookieName = (state: string) => "bump_resend_" + cookieHash(state).slice(0, 20);
const cookieHash = (state: string) => createHash("sha256").update(state).digest("hex");
export const resendOAuth = express.Router();
resendOAuth.get("/client.json", (_req, res) => {
  const origin = getAppOrigin();
  res.json({
    client_id: origin + clientPath,
    client_name: "Bump AI",
    client_uri: origin,
    redirect_uris: [origin + callbackPath],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: "full_access emails:send",
  });
});
resendOAuth.get("/callback", async (req, res) => {
  const state = String(req.query.state ?? "");
  let id: string | undefined;
  const valid =
    /^[\w-]{43}$/.test(state) &&
    (req.headers.cookie || "")
      .split(";")
      .some((pair) => [cookieName(state), "bump_resend_oauth"].some(name => pair.trim() === name + "=" + cookieHash(state)));
  if (valid) {
    res.clearCookie(cookieName(state), { path: callbackPath });
    try {
      id = (await resendCommand("callback", { state, code: String(req.query.code ?? "") })).id;
    } catch {}
  }
  const resultId = valid ? cookieHash(state) : null;
  const nonce = randomBytes(16).toString("hex");
  const result = { type: "bump:resend-oauth", ...(id && /^[a-f\d]{24}$/.test(id) ? { id } : {}) };
  res
    .set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'`,
    })
    .type("html")
    .send(
      "<title>Resend connection</title><p>" +
        (id ? "Resend connected." : "Resend authorization did not complete.") +
        ` Return to your original Bump AI tab.</p><script nonce="${nonce}">const result = ` +
        JSON.stringify(result) + ";const channelName=" + JSON.stringify(resultId && "bump:resend:" + resultId) +
        ";if(channelName && typeof BroadcastChannel==='function'){const channel=new BroadcastChannel(channelName);channel.postMessage(result);channel.close()}" +
        "if(window.opener){window.opener.postMessage(result," + JSON.stringify(getAppOrigin()) + ")}window.close()</script>",
    );
});

export function resendRoutes(project: boolean) {
  const router = express.Router({ mergeParams: true });
  function scope(req: express.Request) {
    const workspaceId = project ? String(req.project.workspaceId) : String(req.params.workspaceId);
    return {
      workspaceId,
      userId: req.userId!,
      projectId: project ? String(req.project._id) : undefined,
      canLink: project && ["owner", "admin"].includes(req.userProjectRole || ""),
    };
  }
  router.get(
    "/",
    route(async (req, res) => {
      const s = scope(req);
      return res.json(await resendState(s.workspaceId, s.userId, s.projectId, s.canLink));
    }),
  );
  router.post(
    "/",
    route(async (req, res) => {
      const { workspaceId, userId, projectId } = scope(req);
      const result = await resendCommand("connect", {
        workspaceId, projectId,
        userId,
        origin: getAppOrigin(),
        input: req.body ?? {},
      });
      if (result.url) {
        const state = new URL(result.url).searchParams.get("state")!;
        res.cookie(cookieName(state), cookieHash(state), {
          httpOnly: true,
          sameSite: "lax",
          secure: getAppOrigin().startsWith("https:"),
          path: callbackPath,
          maxAge: 600000,
        });
        return res.json({ ...result, resultId: cookieHash(state) });
      }
      return res.json(result);
    }),
  );
  if (project) router.route("/requests/:id").get(decide).post(decide);
  if (project) router.get("/activity", route(async (req, res) => {
    const s = scope(req);
    const days = Number(req.query.days || 1);
    if (![1, 7, 30].includes(days)) return res.status(400).json({ error: "Choose a supported time range." });
    return res.json(await projectResendActivity(s.projectId!, s.workspaceId, s.userId, days));
  }));
  function decide(req: express.Request, res: express.Response, next: express.NextFunction) {
    return route(async () => {
      const s = scope(req);
      if (!["owner", "admin", "editor"].includes(req.userProjectRole || "")) throw denied();
      const decision = req.method === "POST" ? req.body?.decision : undefined;
      if (req.method === "POST" && decision !== "send" && decision !== "skip") throw denied();
      return res.json(
        await resendCommand("decision", {
          projectId: s.projectId!,
          userId: s.userId,
          id: String(req.params.id),
          decision,
        }),
      );
    })(req, res, next);
  }
  if (project)
    router.put(
      "/link",
      route(async (req, res) => {
        const s = scope(req);
        if (!s.canLink) throw denied();
        if (req.body?.id === null) {
          if (typeof req.body.accountId !== "string") throw denied();
          await ResendLink.deleteOne({
            _id: s.projectId,
            workspaceId: s.workspaceId,
            accountId: req.body.accountId,
          });
        } else await linkResend(s.projectId!, s.workspaceId, s.userId, req.body?.id);
        return res.json({ success: true });
      }),
    );
  router.post(
    "/:id/key",
    route(async (req, res) => {
      const { workspaceId, userId } = scope(req);
      return res.json(
        await resendCommand("replace", {
          workspaceId,
          userId,
          id: String(req.params.id),
          key: req.body?.key,
        }),
      );
    }),
  );
  router.patch(
    "/:id",
    route(async (req, res) => {
      const { workspaceId, userId } = scope(req);
      const details = await connectionDetails(workspaceId, userId, req.body || {});
      const result = await ResendAccount.updateOne(
        { _id: String(req.params.id), workspaceId, ownerId: userId },
        { $set: details },
      );
      if (!result.matchedCount) throw denied();
      return res.json({ success: true });
    }),
  );
  router.delete(
    "/:id",
    route(async (req, res) => {
      const { workspaceId, userId } = scope(req);
      await requireMember(workspaceId, userId);
      await mongoose.connection.transaction(async (session) => {
        const id = String(req.params.id);
        const result = await ResendAccount.deleteOne({ _id: id, workspaceId, ownerId: userId }, { session });
        if (!result.deletedCount) throw denied();
        await ResendLink.deleteMany({ accountId: id, workspaceId }, { session });
      });
      return res.json({ success: true });
    }),
  );
  return router;
}
