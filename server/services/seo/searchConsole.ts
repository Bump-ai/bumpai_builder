import { createHash, randomBytes } from "node:crypto";
import type { GoogleSearchReport, GoogleSearchRow } from "../../../src/lib/builder/seo.js";
import type { IProjectMetadata } from "../../models/ProjectMetadata.mongoose.js";
import Project from "../../models/ProjectMetadata.mongoose.js";
import { requireProjectOwnerAudience, validateAudience } from '../connectionSharing.js';
import { createUnderPolicy, requireCreation } from '../connectorAdministration.js';
import type { ClientSession } from 'mongoose';
import { SearchConsoleAuthorization, SearchConsoleConnection, SearchConsoleLink } from "../../models/ProjectSearchConsole.mongoose.js";
import { ProjectSeoReview } from "../../models/ProjectSeo.mongoose.js";
import { isLocalMode } from "../../local/config.js";
import { checkProjectAccess } from "../../utils/workspaceUtils.js";
import { EnvelopeEncryptionService } from "../credentials/EnvelopeEncryptionService.js";
import { appOrigin } from "../supabase/policy.js";
import { AppDatabaseError } from "../app-database/config.js";
import { trafficRange } from "../projectTraffic.js";
import { publicSeoUrl, requirePublishedSeoSitemap } from "./projectReview.js";
import { GOOGLE_SCOPES, normalizeGoogleScope, type ConnectorSearchQuery } from "../../../src/lib/builder/connectors.js";
import { useSearchConsoleBroker, searchConsoleBroker } from './broker.js';

const scope = "https://www.googleapis.com/auth/";
const readScope = scope + "webmasters.readonly";
const manageScope = scope + "webmasters";
const verificationScope = GOOGLE_SCOPES[2].id;
const callbackPath = "/api/integrations/search-console/callback";
export const searchConsoleCallbackPath = callbackPath;
const tokenUrl = "https://oauth2.googleapis.com/token";
const webmasters = "https://www.googleapis.com/webmasters/v3/sites";
const urlInspection = "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect";
const verification = "https://www.googleapis.com/siteVerification/v1";
const permissions = ["siteOwner", "siteFullUser", "siteRestrictedUser"];
type Tokens = { access_token: string; refresh_token: string; expires_at: number; scopes: string[] };
type GoogleTokens = { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string };
type Property = { siteUrl: string; permissionLevel: string };
type QueryRow = { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number };
type Connection = NonNullable<Awaited<ReturnType<typeof getConnection>>>;
const hash = (value: string) => createHash("sha256").update(value);
const aad = (kind: string, projectId: string) => Buffer.from(JSON.stringify(["search-console", kind, appOrigin(), projectId]));

export const searchConsoleConfigured = () => Boolean(process.env.GOOGLE_SEARCH_CONSOLE_CLIENT_ID && process.env.GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET);
const config = () => {
  if (!searchConsoleConfigured()) throw new AppDatabaseError("Google Search Console is not configured for this environment.", "SEARCH_CONSOLE_UNAVAILABLE", 503);
  return {
    client_id: process.env.GOOGLE_SEARCH_CONSOLE_CLIENT_ID!,
    client_secret: process.env.GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET!,
  };
};
export function searchConsoleRedirectUri(origin = appOrigin(), local = isLocalMode()) {
  const url = new URL(callbackPath, origin);
  if (local) {
    url.protocol = "http:";
    url.hostname = "localhost";
    url.pathname += "/local";
  }
  return url.toString();
}
const invalidateReview = (projectId: string) => ProjectSeoReview.updateOne({ _id: projectId }, { $unset: { revision: "" } });
function googleError(status: number) {
  if (status === 400 || status === 401 || status === 403) return new AppDatabaseError("Google could not authorize this operation. Check your property permissions or reconnect.", "SEARCH_CONSOLE_GOOGLE_ACCESS", 403);
  return new AppDatabaseError("Google Search Console is temporarily unavailable.", "SEARCH_CONSOLE_GOOGLE_ERROR", 502);
}

async function google<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(9000) });
  if (!response.ok) throw googleError(response.status);
  if (response.status === 204 || init.method === "PUT") {
    await response.body?.cancel();
    return undefined as T;
  }
  return response.json() as Promise<T>;
}

const exchange = (params: Record<string, string>) => google<GoogleTokens>(tokenUrl, {
  method: "POST", body: new URLSearchParams({ ...config(), ...params }),
});

function withTokens(response: GoogleTokens, old?: Tokens): Tokens {
  const refresh = response.refresh_token || old?.refresh_token;
  const scopes = response.scope?.split(/\s+/) ?? old?.scopes ?? [];
  if (!refresh || !response.access_token || ![manageScope, readScope].some(value => scopes.includes(value))) throw googleError(403);
  return { access_token: response.access_token, refresh_token: refresh, scopes,
    expires_at: Date.now() + 1000 * (response.expires_in || 3600) };
}

export async function getConnection(project: IProjectMetadata) {
  const site = publicSeoUrl(project);
  const link = await SearchConsoleLink.findOne({ _id: String(project._id) }).lean();
  if (link) return !link.site || link.site === site ? SearchConsoleConnection.findById(link.connectionId).lean().exec() : null;
  if (!site) return null;
  return SearchConsoleConnection.findOne({ _id: String(project._id), site, ownerId: { $exists: false } }).lean().exec();
}

export async function tokens(connection: Connection, effective = true): Promise<Tokens> {
  if (useSearchConsoleBroker()) throw new Error('Search Console credentials may only be unlocked inside the credential broker.');
  if (connection.enabled === false) throw new AppDatabaseError("This connection is disabled.", "CONNECTOR_DISABLED", 409);
  const context = aad("connection", connection._id);
  const encryption = new EnvelopeEncryptionService();
  const old = JSON.parse(await encryption.decrypt(connection.credential, context)) as Tokens;
  const select = (access: Tokens): Tokens => effective
    ? { ...access, scopes: effectiveSearchScopes(access.scopes, connection.selectedScopes) }
    : { ...access, scopes: [...new Set(access.scopes.map(normalizeGoogleScope))] };
  if (old.expires_at - Date.now() > 60_000) return select(old);
  const next = withTokens(await exchange({ grant_type: "refresh_token", refresh_token: old.refresh_token }), old);
  const credential = await encryption.encrypt(JSON.stringify(next), context);
  await SearchConsoleConnection.updateOne({ _id: connection._id, "credential.ciphertext": connection.credential.ciphertext }, { $set: { credential } });
  return select(next);
}

export function effectiveSearchScopes(granted: string[], selected?: string[]) {
  const normalized = [...new Set(granted.map(normalizeGoogleScope))];
  if (!selected?.length) return normalized;
  // Google's manage grant includes reads, but a read-only Bump selection must never permit writes.
  return [...new Set(selected.map(normalizeGoogleScope))].filter(scope => normalized.includes(scope) || scope === readScope && normalized.includes(manageScope));
}

function request<T>(url: string, access: Tokens, method = "GET", body?: unknown) {
  return google<T>(url, { method, headers: { Authorization: `Bearer ${access.access_token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
}

export function matchingSearchProperty(entries: Property[], site: string) {
  const url = new URL(site);
  const usable = entries.filter(entry => permissions.includes(entry.permissionLevel));
  return usable.find(entry => entry.siteUrl === site) ?? usable.filter(entry => {
    if (!entry.siteUrl.startsWith("sc-domain:")) return false;
    const domain = entry.siteUrl.slice("sc-domain:".length).toLowerCase();
    return url.hostname === domain || url.hostname.endsWith("." + domain);
  }).sort((left, right) => right.siteUrl.length - left.siteUrl.length)[0];
}

export function projectSearchFilter(site: string, property?: string) {
  // An exact URL-prefix property already scopes the report. Adding a page
  // filter would switch Google's aggregate from property to page counting.
  if (site === property) return [];
  const origin = new URL(site).origin.replace(/[.*+?^$${}()|[\]\\]/g, "\\$&");
  return [{ filters: [{ dimension: "page", operator: "includingRegex", expression: "^" + origin + "/" }] }];
}

export function searchConsoleSiteConstraints(site: string) {
  const hostname = new URL(site).hostname.toLowerCase();
  const local = hostname === "localhost" || hostname.endsWith(".localhost") || /^127\./.test(hostname) || hostname === "[::1]";
  return local ? {
    canVerify: false,
    instructions: "This is a local development address. Google cannot crawl or verify localhost sites. Local publishing cannot complete verification or sitemap submission. Do not ask the user to publish locally to fix this. A publicly reachable hosted URL is required; do not claim live search data is available for this address.",
  } : { canVerify: true };
}

async function property(access: Tokens, site: string) {
  const result = await request<{ siteEntry?: Property[] }>(webmasters, access);
  return matchingSearchProperty(result.siteEntry ?? [], site);
}

type AuthorizationOptions = { connectionId?: string; scopes?: string[]; popup?: boolean; accountOnly?: boolean; sharing?: unknown; sharedWith?: unknown };

export async function beginSearchConsole(project: IProjectMetadata, userId: string, manage: boolean, options?: AuthorizationOptions) {
  if (useSearchConsoleBroker()) return searchConsoleBroker('authorize', { projectId: String(project._id), userId, manage, options });
  const site = publicSeoUrl(project) || undefined;
  if (!site && !options?.accountOnly) throw new AppDatabaseError("Publish this project before connecting Search Console for the site.", "CONNECTOR_PUBLISH_REQUIRED", 409);
  return createAuthorization(String(project.workspaceId), userId, manage, options, { projectId: String(project._id), site });
}

export async function beginWorkspaceSearchConsole(workspaceId: string, userId: string, options?: AuthorizationOptions) {
  if (useSearchConsoleBroker()) return searchConsoleBroker('workspace-authorize', { workspaceId, userId, options });
  await (await import('./connector.js')).searchWorkspaceAccess(workspaceId, userId, true);
  return createAuthorization(workspaceId, userId, false, options);
}

async function createAuthorization(workspaceId: string, userId: string, manage: boolean, options?: AuthorizationOptions, project?: { projectId: string; site?: string }) {
  const { client_id } = config();
  if (!options?.connectionId) await requireCreation(workspaceId, userId, 'google_search_console');
  const requested = options?.scopes ?? (manage ? [readScope, manageScope, verificationScope] : [readScope]);
  if (!Array.isArray(requested) || requested.some(value => typeof value !== 'string')) throw googleError(400);
  const scopes = [...new Set(requested.map(normalizeGoogleScope))];
  if (!scopes.includes(readScope) || scopes.some(value => ![readScope, manageScope, verificationScope].includes(value))) throw googleError(400);
  if (options?.connectionId) {
    const existing = await SearchConsoleConnection.findById(options.connectionId).lean();
    if (!existing || existing.ownerId !== userId || existing.workspaceId !== workspaceId) throw googleError(403);
  }
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const id = hash(state).digest("hex");
  const audience = options?.connectionId ? {} : await validateAudience(workspaceId, userId, options?.sharing, options?.sharedWith);
  await SearchConsoleAuthorization.create({ ...audience,
    _id: id, ...project, workspaceId, userId, connectionId: options?.connectionId, scopes, popup: options?.popup, accountOnly: options?.accountOnly, expiresAt: new Date(Date.now() + 10 * 60_000),
    verifier: await new EnvelopeEncryptionService().encrypt(verifier, aad(id, project?.projectId ?? workspaceId)),
  });
  const query = new URLSearchParams({
    client_id, redirect_uri: searchConsoleRedirectUri(), response_type: "code", state, access_type: "offline", prompt: "select_account consent", include_granted_scopes: "true",
    code_challenge: hash(verifier).digest("base64url"), code_challenge_method: "S256",
    scope: scopes.join(" "),
  });
  return { state, resultId: id, url: "https://accounts.google.com/o/oauth2/v2/auth?" + query };
}

export async function completeSearchConsole(state: string, code?: string) {
  if (useSearchConsoleBroker()) return searchConsoleBroker('complete', { state, code });
  const id = hash(state).digest("hex");
  const pending = await SearchConsoleAuthorization.findOneAndDelete({ _id: id, expiresAt: { $gt: new Date() } }).lean();
  if (!pending) return null;
  const project = pending.projectId ? await Project.findOne({ _id: pending.projectId, status: { $ne: "deleted" } }) : null;
  if (pending.projectId && !project) return null;
  const workspaceId = project ? String(project.workspaceId) : pending.workspaceId;
  if (!workspaceId || (pending.workspaceId && pending.workspaceId !== workspaceId)) return null;
  if (project) {
    const { role } = await checkProjectAccess(project, pending.userId);
    if (!["owner", "admin"].includes(role) || !pending.accountOnly && (publicSeoUrl(project) || undefined) !== pending.site) return null;
  } else await (await import('./connector.js')).searchWorkspaceAccess(workspaceId, pending.userId, true);
  let connected = false;
  if (code) {
    try {
      const encryption = new EnvelopeEncryptionService();
      const verifier = await encryption.decrypt(pending.verifier, aad(id, pending.projectId ?? workspaceId));
      const access = withTokens(await exchange({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: searchConsoleRedirectUri() }));
      const connectionId = pending.connectionId || new (await import("mongoose")).default.Types.ObjectId().toString();
      const credential = await encryption.encrypt(JSON.stringify(access), aad("connection", connectionId));
      const audience = pending.connectionId ? await SearchConsoleConnection.findOne({ _id: pending.connectionId, ownerId: pending.userId, workspaceId }).select('sharedWith shareWorkspace').lean()
        : await validateAudience(workspaceId, pending.userId, pending.shareWorkspace ? 'workspace' : pending.sharedWith?.length ? 'people' : 'private', pending.sharedWith);
      if (!audience) return null;
      if (project && !pending.accountOnly) await requireProjectOwnerAudience(workspaceId, project.userId, pending.userId, audience);
      const save = async (session?: ClientSession) => SearchConsoleConnection.updateOne({ _id: connectionId, ownerId: pending.userId, workspaceId }, {
        $set: { ...(pending.site ? { site: pending.site } : {}), credential, connectedAt: new Date(), selectedScopes: pending.scopes || access.scopes },
        $setOnInsert: { name: "Google Search Console", approval: "ask", enabled: true, shareWorkspace: !!audience.shareWorkspace, sharedWith: audience.sharedWith || [] },
        $unset: { verificationToken: "" },
      }, { upsert: !pending.connectionId, session });
      const saved = pending.connectionId ? await save() : await createUnderPolicy(workspaceId, pending.userId, 'google_search_console', save);
      if (!saved.matchedCount && !saved.upsertedCount) return null;
      await SearchConsoleLink.updateMany({ connectionId }, { $unset: { verificationToken: "" } });
      if (pending.projectId && !pending.accountOnly) {
        await SearchConsoleLink.updateOne({ _id: pending.projectId }, {
          $set: { connectionId, ...(pending.site ? { site: pending.site } : {}) },
          $unset: { verificationToken: "", ...(!pending.site ? { site: "" } : {}) },
        }, { upsert: true });
        await invalidateReview(pending.projectId);
      }
      connected = true;
    } catch { /* Return a generic status without exposing Google credentials or responses. */ }
  }
  return { projectId: pending.projectId, workspaceId, connected, popup: pending.popup, returnToBuilder: pending.accountOnly, resultId: id };
}

const metrics = (row?: QueryRow) => ({ clicks: row?.clicks ?? 0, impressions: row?.impressions ?? 0, ctr: row?.ctr ?? 0, position: row?.position ?? 0 });
export async function searchConsoleReport(project: IProjectMetadata, canManage: boolean, query: Record<string, unknown>, userId?: string): Promise<GoogleSearchReport> {
  if (useSearchConsoleBroker()) return searchConsoleBroker('report', { projectId: String(project._id), userId, query });
  const range = trafficRange(query);
  if (!range) throw new AppDatabaseError("Choose a valid date range.", "SEARCH_CONSOLE_DATE_RANGE", 400);
  if (!searchConsoleConfigured() || !publicSeoUrl(project)) return { status: "unavailable", canManage };
  const connection = await getConnection(project);
  if (!connection) return { status: "disconnected", canManage };
  try {
    const access = await tokens(connection);
    const site = publicSeoUrl(project)!;
    const selected = await property(access, site);
    const canManageSite = access.scopes.includes(manageScope) && access.scopes.includes(verificationScope);
    if (!selected) return { status: "unverified", canManage, canManageSite, verificationPending: Boolean((await SearchConsoleLink.findById(String(project._id)).lean())?.verificationToken || connection.verificationToken) };
    const common = {
      startDate: range.from.toISOString().slice(0, 10),
      endDate: new Date(Math.max(range.from.getTime(), range.until.getTime() - 1)).toISOString().slice(0, 10),
      type: "web", dimensionFilterGroups: projectSearchFilter(site, selected.siteUrl),
    };
    const endpoint = webmasters + "/" + encodeURIComponent(selected.siteUrl) + "/searchAnalytics/query";
    const [search, summary] = await Promise.all([
      request<{ rows?: QueryRow[] }>(endpoint, access, "POST", { ...common, dimensions: ["query"], rowLimit: 25 }),
      request<{ rows?: QueryRow[] }>(endpoint, access, "POST", { ...common, rowLimit: 1 }),
    ]);
    const rows: GoogleSearchRow[] = (search.rows ?? []).flatMap(row => row.keys?.[0] ? [{ label: row.keys[0], ...metrics(row) }] : []);
    const total = summary.rows?.[0];
    return { status: "connected", canManage, property: selected.siteUrl, canManageSite, rows, totals: total ? metrics(total) : undefined };
  } catch (error) {
    if (error instanceof AppDatabaseError && error.statusCode === 403) return { status: "reconnect", canManage };
    throw error;
  }
}

export async function disconnectSearchConsole(project: IProjectMetadata) {
  const projectId = String(project._id);
  await SearchConsoleAuthorization.deleteMany({ projectId });
  await SearchConsoleLink.deleteOne({ _id: projectId });
  // Legacy project-only credentials are removed only when still unclaimed.
  await SearchConsoleConnection.deleteOne({ _id: projectId, ownerId: { $exists: false } });
  await invalidateReview(projectId);
}

export async function searchConsoleSetup(project: IProjectMetadata, action: "prepare" | "verify" | "sitemap", userId?: string) {
  if (useSearchConsoleBroker()) return searchConsoleBroker('setup', { projectId: String(project._id), userId, action });
  const publishedSite = publicSeoUrl(project);
  const constraints = publishedSite ? searchConsoleSiteConstraints(publishedSite) : undefined;
  if (constraints && !constraints.canVerify && action !== "prepare") throw new AppDatabaseError(constraints.instructions!, "SEARCH_CONSOLE_PUBLIC_REQUIRED", 409);
  const connection = await getConnection(project);
  if (!connection) throw new AppDatabaseError("Connect Google Search Console first.", "SEARCH_CONSOLE_REQUIRED", 409);
  const access = await tokens(connection);
  const site = { type: "SITE", identifier: publicSeoUrl(project)! };
  if ((action !== "prepare" && !access.scopes.includes(manageScope)) || (action !== "sitemap" && !access.scopes.includes(verificationScope))) throw googleError(403);
  if (action === "prepare") {
    const result = await request<{ token?: string }>(verification + "/token", access, "POST", { site, verificationMethod: "META" });
    const tag = result.token?.match(/^<meta\s+name=["']google-site-verification["']\s+content=["']([\w-]{10,256})["']\s*\/?>$/i);
    if (!tag) throw googleError(502);
    await SearchConsoleLink.updateOne({ _id: String(project._id) }, { $set: { connectionId: connection._id, site: publicSeoUrl(project)!, verificationToken: tag[1] } }, { upsert: true });
    return { tag: `<meta name="google-site-verification" content="${tag[1]}">`, ...constraints };
  }
  const endpoint = webmasters + "/" + encodeURIComponent(publicSeoUrl(project)!);
  if (action === "verify") {
    if (!(await SearchConsoleLink.findById(String(project._id)).lean())?.verificationToken && !connection.verificationToken) throw new AppDatabaseError("Prepare and publish the verification tag first.", "SEARCH_CONSOLE_TAG_REQUIRED", 409);
    await request(verification + "/webResource?verificationMethod=META", access, "POST", { site });
    await request(endpoint, access, "PUT");
    await SearchConsoleLink.updateOne({ _id: String(project._id), connectionId: connection._id }, { $unset: { verificationToken: "" } });
  } else {
    const selected = await property(access, publicSeoUrl(project)!);
    if (!selected) throw new AppDatabaseError("Verify the published site before submitting a sitemap.", "SEARCH_CONSOLE_VERIFICATION_REQUIRED", 409);
    await requirePublishedSeoSitemap(project);
    await request(webmasters + "/" + encodeURIComponent(selected.siteUrl) + "/sitemaps/" + encodeURIComponent(publicSeoUrl(project)! + "sitemap.xml"), access, "PUT");
  }
  await invalidateReview(String(project._id));
  return { ok: true };
}

export async function searchConsoleCheck(project: IProjectMetadata, userId?: string): Promise<boolean | undefined> {
  if (useSearchConsoleBroker()) return (await searchConsoleBroker('check', { projectId: String(project._id), userId })) ?? undefined;
  const connection = await getConnection(project);
  if (!connection) return undefined;
  const access = await tokens(connection);
  const selected = await property(access, publicSeoUrl(project)!);
  if (!selected) return false;
  const result = await request<{ sitemap?: { path: string; errors?: string | number }[] }>(
    webmasters + "/" + encodeURIComponent(selected.siteUrl) + "/sitemaps", access,
  );
  return Boolean(result.sitemap?.some(sitemap => sitemap.path === publicSeoUrl(project)! + "sitemap.xml" && !Number(sitemap.errors ?? 0)));
}

// Only named, project-scoped operations are exposed to the agent gateway.
export function searchConsoleQuery(site: string, input: ConnectorSearchQuery = {}, now = new Date()) {
  const invalid = () => new AppDatabaseError("Use valid dates, dimensions and pagination for the Search Console query.", "SEARCH_CONSOLE_QUERY", 400);
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !["startDate", "endDate", "dimensions", "rowLimit", "startRow", "searchType"].includes(key))) throw invalid();
  const endDate = input.endDate ?? now.toISOString().slice(0, 10);
  const startDate = input.startDate ?? new Date(now.getTime() - 6 * 86400000).toISOString().slice(0, 10);
  const date = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!date(startDate) || !date(endDate) || startDate > endDate || endDate > now.toISOString().slice(0, 10) || Date.parse(startDate) < now.getTime() - 490 * 86400000) throw invalid();
  const dimensions = input.dimensions ?? ["query"];
  if (!Array.isArray(dimensions) || dimensions.length > 5 || new Set(dimensions).size !== dimensions.length || dimensions.some(value => !["query", "page", "country", "device", "date"].includes(value))) throw invalid();
  const rowLimit = input.rowLimit ?? 100, startRow = input.startRow ?? 0, type = input.searchType ?? "web";
  if (!Number.isInteger(rowLimit) || rowLimit < 1 || rowLimit > 500 || !Number.isInteger(startRow) || startRow < 0 || startRow > 50000 || !["web", "image", "video", "news"].includes(type)) throw invalid();
  return { startDate, endDate, dimensions, rowLimit, startRow, type, dimensionFilterGroups: projectSearchFilter(site) };
}

export function searchConsoleInspectionUrl(site: string, input: unknown = "/") {
  const invalid = () => new AppDatabaseError("Choose a canonical page URL on this published site without a query string or fragment.", "SEARCH_CONSOLE_INSPECTION_URL", 400);
  if (typeof input !== "string" || !input || input.length > 2048 || !/^(?:\/(?![\/\\])|https?:\/\/)/i.test(input)
    || /[\\?#\u0000-\u001f\u007f]/.test(input)) throw invalid();
  const base = new URL(site);
  let url: URL;
  try { url = new URL(input, base); }
  catch { throw invalid(); }
  if (url.origin !== base.origin || url.username || url.password) throw invalid();
  return url.href;
}

export async function searchConsoleRead(project: IProjectMetadata, operation: "sites" | "sitemaps" | "search" | "inspect_url", query?: ConnectorSearchQuery, inspectionUrl?: string) {
  const connection = await getConnection(project);
  if (!connection) throw new AppDatabaseError("Connect Google Search Console first.", "SEARCH_CONSOLE_REQUIRED", 409);
  const access = await tokens(connection);
  const site = publicSeoUrl(project);
  if (!site) {
    if (operation !== "sites") throw new AppDatabaseError("Publish this project before using site-specific Search Console tools.", "CONNECTOR_PUBLISH_REQUIRED", 409);
    const result = await request<{ siteEntry?: Property[] }>(webmasters, access);
    const properties = (result.siteEntry ?? []).filter(entry => permissions.includes(entry.permissionLevel)).slice(0, 100)
      .map(({ siteUrl, permissionLevel }) => ({ siteUrl, permissionLevel }));
    return { properties, note: "These properties belong to the connected account. This project has no published URL yet." };
  }
  const selected = await property(access, site);
  if (operation === "sites") return { site, property: selected || null, ...searchConsoleSiteConstraints(site) };
  if (operation === "inspect_url") {
    const url = searchConsoleInspectionUrl(site, inspectionUrl);
    if (!selected) return { site, property: null, inspectionUrl: url, instructions: "No accessible verified property matches the project's published site." };
    const response = await request<{ inspectionResult?: { inspectionResultLink?: string; indexStatusResult?: {
      verdict?: string; coverageState?: string; indexingState?: string; robotsTxtState?: string;
      pageFetchState?: string; lastCrawlTime?: string; googleCanonical?: string; userCanonical?: string;
    } } }>(urlInspection, access, "POST", { inspectionUrl: url, siteUrl: selected.siteUrl });
    const { inspectionResultLink, indexStatusResult } = response.inspectionResult ?? {};
    const { verdict, coverageState, indexingState, robotsTxtState, pageFetchState, lastCrawlTime, googleCanonical, userCanonical } = indexStatusResult ?? {};
    return { site, property: selected.siteUrl, inspectionUrl: url, inspectionResultLink,
      indexStatus: indexStatusResult ? { verdict, coverageState, indexingState, robotsTxtState, pageFetchState, lastCrawlTime, googleCanonical, userCanonical } : null,
      note: "This reports Google's recorded index status. To test the live URL or request indexing, use URL Inspection in Google Search Console." };
  }
  if (operation === "search") {
    const body = { ...searchConsoleQuery(site, query), dimensionFilterGroups: projectSearchFilter(site, selected?.siteUrl) };
    if (!selected) return { site, property: null, rows: [], instructions: "No accessible verified property matches the project's published site." };
    const result = await request<{ rows?: QueryRow[] }>(webmasters + "/" + encodeURIComponent(selected.siteUrl) + "/searchAnalytics/query", access, "POST", body);
    return { site, property: selected.siteUrl, ...body, rows: (result.rows || []).map(row => ({ keys: row.keys || [], ...metrics(row) })),
      nextStartRow: (result.rows?.length || 0) === body.rowLimit ? body.startRow + body.rowLimit : null,
      indexingStatus: "not_checked",
      note: "Dates use Google's Pacific time zone. Google may omit anonymized queries and recent data. Empty rows mean no report data was returned, not proven zero traffic. This API does not report indexing status: never claim indexed or not indexed from these results. Grouped rows may not sum to ungrouped totals." };
  }
  if (!selected) return { site, sitemaps: [], verified: false };
  const result = await request<{ sitemap?: { path: string; errors?: string | number; warnings?: string | number; lastSubmitted?: string }[] }>(webmasters + "/" + encodeURIComponent(selected.siteUrl) + "/sitemaps", access);
  return { site, property: selected.siteUrl, sitemaps: (result.sitemap || []).filter(item => item.path.startsWith(site)).map(({ path, errors, warnings, lastSubmitted }) => ({ path, errors, warnings, lastSubmitted })),
    note: "Sitemap submission and processing do not establish whether its pages are indexed. Indexing status is not checked by this operation." };
}
