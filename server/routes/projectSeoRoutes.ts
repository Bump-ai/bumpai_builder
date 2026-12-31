import express from "express";
import rateLimit from "express-rate-limit";
import { parseCookie } from "cookie";
import { timingSafeEqual, randomBytes } from "node:crypto";
import type { SeoCheck } from "../../src/lib/builder/seo.js";
import { isLocalMode } from "../local/config.js";
import { AppDatabaseError } from "../services/app-database/config.js";
import { appOrigin } from "../services/supabase/policy.js";
import { scanSeo, seoRepair, seoReviewState, setSeoIgnored, publicSeoUrl } from "../services/seo/projectReview.js";
import {
  beginSearchConsole, beginWorkspaceSearchConsole, completeSearchConsole, disconnectSearchConsole, searchConsoleCallbackPath,
  searchConsoleCheck, searchConsoleReport, searchConsoleSetup, getConnection,
} from "../services/seo/searchConsole.js";
import { connectorState, requireConnection, updateConnection, linkConnection, deleteConnection, decideConnectorRequest, workspaceConnectorState, updateWorkspaceConnection, deleteWorkspaceConnection } from "../services/seo/connector.js";

const router = express.Router({ mergeParams: true });
const checks = new Set<SeoCheck>(["indexing", "structure", "metadata", "sitemap", "social", "acquisition", "structuredData", "robots", "basics", "ai", "google"]);
const canManage = (req: express.Request) => ["owner", "admin"].includes(req.userProjectRole || "");
const cookieOptions = () => ({
  httpOnly: true, sameSite: "lax" as const, secure: !isLocalMode() || appOrigin().startsWith("https:"),
  path: searchConsoleCallbackPath,
});
const cookieName = (state: string) => "bump_search_console_" + state.slice(0, 12);
router.use(rateLimit({ windowMs: 60_000, limit: 90, keyGenerator: req => req.userId! }));

const action = (handler: (req: express.Request, res: express.Response) => Promise<unknown>, ownerOnly = false) =>
  async (req: express.Request, res: express.Response) => {
    try {
      if (ownerOnly && !canManage(req)) return res.sendStatus(403);
      res.json(await handler(req, res));
    } catch (error) {
      if (error instanceof AppDatabaseError) return res.status(error.statusCode).json({ error: error.message, code: error.code });
      res.status(503).json({ error: "This SEO & AEO request couldn’t be completed. Try again." });
    }
  };

router.get("/", action(req => seoReviewState(req.project)));
router.post("/scan", action(req => scanSeo(req.project, req.body?.automatic === true, () => searchConsoleCheck(req.project, req.userId))));
router.patch("/findings/:id", action(req => {
  const id = req.params.id as SeoCheck;
  if (!checks.has(id) || typeof req.body?.ignored !== "boolean") {
    throw new AppDatabaseError("Choose an SEO finding and an ignore state.", "SEO_FINDING_INVALID", 400);
  }
  return setSeoIgnored(req.project, id, req.body.ignored);
}));
router.post("/repair", action(req => seoRepair(req.project, req.body?.findings)));
router.get("/google", action(async req => {
  if (publicSeoUrl(req.project) && await getConnection(req.project)) await requireConnection(req.project, req.userId!);
  return searchConsoleReport(req.project, canManage(req), req.query, req.userId);
}));
router.get("/connectors", action(req => connectorState(req.project, req.userId!)));
router.patch("/connectors/:connectionId", action(req => updateConnection(req.project, req.userId!, String(req.params.connectionId), req.body), true));
router.post("/connectors/:connectionId/link", action(req => linkConnection(req.project, req.userId!, String(req.params.connectionId)), true));
router.delete("/connectors/:connectionId", action(req => deleteConnection(req.project, req.userId!, String(req.params.connectionId)), true));
router.get("/connector-requests/:id", action(req => decideConnectorRequest(req.project, req.userId!, String(req.params.id))));
router.post("/connector-requests/:id", action(req => {
  if (!["approve", "skip"].includes(req.body?.decision)) throw new AppDatabaseError("Choose approve or skip.", "CONNECTOR_DECISION", 400);
  return decideConnectorRequest(req.project, req.userId!, String(req.params.id), req.body.decision);
}, true));
router.post("/google/connect", action(async (req, res) => {
  if (req.body?.connectionId) await requireConnection(req.project, req.userId!, req.body.connectionId, true);
  const result = await beginSearchConsole(req.project, req.userId!, req.body?.manage === true, { connectionId: req.body?.connectionId, scopes: req.body?.scopes, popup: req.body?.popup === true, accountOnly: req.body?.accountOnly === true, sharing: req.body?.sharing, sharedWith: req.body?.sharedWith });
  res.cookie(cookieName(result.state), result.state, { ...cookieOptions(), maxAge: 600_000 });
  return { url: result.url, resultId: result.resultId };
}, true));
router.delete("/google", action(async req => {
  await disconnectSearchConsole(req.project);
  return { ok: true };
}, true));
router.post("/google/setup", action(async req => {
  await requireConnection(req.project, req.userId!);
  const choice = req.body?.action;
  if (choice !== "prepare" && choice !== "verify" && choice !== "sitemap") throw new AppDatabaseError("Choose a Search Console setup step.", "SEARCH_CONSOLE_ACTION", 400);
  return searchConsoleSetup(req.project, choice, req.userId);
}, true));

export const searchConsoleOAuth = express.Router();
export const workspaceSearchConsole = express.Router({ mergeParams: true });
workspaceSearchConsole.use(rateLimit({ windowMs: 60_000, limit: 90, keyGenerator: req => req.userId! }));
workspaceSearchConsole.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
workspaceSearchConsole.get('/connectors', action(req => workspaceConnectorState(String(req.params.workspaceId), req.userId!)));
workspaceSearchConsole.patch('/connectors/:connectionId', action(req => updateWorkspaceConnection(String(req.params.workspaceId), req.userId!, String(req.params.connectionId), req.body)));
workspaceSearchConsole.delete('/connectors/:connectionId', action(req => deleteWorkspaceConnection(String(req.params.workspaceId), req.userId!, String(req.params.connectionId))));
workspaceSearchConsole.post('/google/connect', action(async (req, res) => {
  const result = await beginWorkspaceSearchConsole(String(req.params.workspaceId), req.userId!, { connectionId: req.body?.connectionId, scopes: req.body?.scopes, popup: req.body?.popup === true, sharing: req.body?.sharing, sharedWith: req.body?.sharedWith });
  res.cookie(cookieName(result.state), result.state, { ...cookieOptions(), maxAge: 600_000 });
  return { url: result.url, resultId: result.resultId };
}));
searchConsoleOAuth.use(rateLimit({ windowMs: 60_000, limit: 60 }));
function callbackParameters({ state, code, error }: express.Request["query"]): { state: string; code?: string; error?: string } | null {
  if (typeof state !== "string" || !/^[\w-]{43}$/.test(state) ||
    !(typeof code === "string" && /^[\x21-\x7e]{1,4096}$/.test(code) && error === undefined ||
      typeof error === "string" && /^[\w-]{1,128}$/.test(error) && code === undefined)) return null;
  return { state, ...(typeof code === "string" ? { code } : { error: error as string }) };
}

searchConsoleOAuth.get("/callback/local", (req, res) => {
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  if (!isLocalMode()) return res.sendStatus(404);
  const params = callbackParameters(req.query);
  if (!params) return res.sendStatus(400);
  const destination = new URL(searchConsoleCallbackPath, appOrigin());
  destination.searchParams.set("state", params.state);
  if (params.code !== undefined) destination.searchParams.set("code", params.code);
  else if (params.error !== undefined) destination.searchParams.set("error", params.error);
  return res.redirect(destination.toString());
});

searchConsoleOAuth.get("/callback", async (req, res) => {
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  const params = callbackParameters(req.query);
  if (!params) return res.sendStatus(400);
  const { state, code } = params;
  const name = cookieName(state);
  const saved = parseCookie(req.headers.cookie || "")[name];
  if (!saved || !/^[\w-]{43}$/.test(saved) || !timingSafeEqual(Buffer.from(saved), Buffer.from(state))) return res.sendStatus(400);
  try {
    res.clearCookie(name, cookieOptions());
    const result = await completeSearchConsole(state, code);
    if (!result || !/^[a-f\d]{24}$/i.test(result.projectId ?? result.workspaceId)) return res.sendStatus(400);
    if (result.popup) {
      const nonce = randomBytes(18).toString("base64");
      res.set("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`);
      return res.type("html").send(`<!doctype html><title>Google Search Console</title><p>${result.connected ? "Google connected. You can close this window." : "Google authorization did not complete. Close this window and retry."}</p><script nonce="${nonce}">new BroadcastChannel(${JSON.stringify("bump:search-console:" + result.resultId)}).postMessage(${JSON.stringify(result.connected ? "connected" : "error")});window.close();</script>`);
    }
    if (result.projectId && result.returnToBuilder) {
      return res.redirect(appOrigin() + "/projects/" + result.projectId + "/builder");
    }
    const returnTo = result.projectId ? `/projects/${result.projectId}/builder?view=analytics&channel=search` : `/dashboard?connector=google_search_console`;
    return res.redirect(`${appOrigin()}${returnTo}&google=${result.connected ? "connected" : "error"}&googleResult=${result.resultId}`);
  } catch {
    return res.status(503).send("Google Search Console authorization could not be completed. Return to Bump AI and retry.");
  }
});

export default router;
