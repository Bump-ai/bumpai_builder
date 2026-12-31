import { readShopifyFields, shopifyText, shopifyTimelineLabels, type ShopifyField } from './shopify';
import { publicStripeText, readStripeDetailFields, stripeTimelineLabels, type StripeDetailField } from "./stripe-payments";

export type ConnectorTimelineDetail = { kind: "connector"; text: string; connector: string; connectionId: string; connectionName: string; method: string; path: string; body?: unknown; outcome?: string; state?: "pending" | "reconnect" | "succeeded" | "failed"; headers?: Record<string, string> };
export type StripeTimelineDetail = { kind: "stripe"; text: string; fields: StripeDetailField[]; state?: "pending" | "succeeded" | "failed"; presentation?: "product" };
export type ShopifyTimelineDetail = { kind: 'shopify'; text: string; fields: ShopifyField[]; count?: number; state?: 'pending' | 'succeeded' | 'failed'; presentation?: 'connected' };
export type TimelineDetail = { kind: "resend-connected"; text: string } | ShopifyTimelineDetail | { kind: "command" | "sql" | "note"; text: string } | ConnectorTimelineDetail | StripeTimelineDetail |
  { kind: "preview-inspection"; text: string; inspectionId: string; hasSource: boolean };
export type RunTimelineEntry = { id?: string; label: string; timestamp: string; status?: string; detail?: TimelineDetail };

export function readTimelineDetail(value: unknown): TimelineDetail | undefined {
  if (!value || typeof value !== "object") return;
  const { kind, text } = value as Partial<TimelineDetail>;
  if (kind === "resend-connected") {
    if (typeof text !== "string" || !text.startsWith("Connected to ") || text.length > 100) return;
    return { kind, text: text.replace(/\bre_[\w-]{12,}\b/g, "[credential hidden]") };
  }
  if (kind === "shopify") {
    const row = value as ShopifyTimelineDetail;
    return { kind, text: shopifyText(text), fields: readShopifyFields(row.fields),
      ...(Number.isInteger(row.count) && row.count! > 0 && row.count! <= 50 ? { count: row.count } : {}),
      ...(["pending", "succeeded", "failed"].includes(row.state ?? "") ? { state: row.state } : {}),
      ...(row.presentation === "connected" && row.state === "succeeded" ? { presentation: "connected" } : {}) };
  }
  if (kind === "stripe") {
    const row = value as StripeTimelineDetail;
    return { kind, text: publicStripeText(text), fields: readStripeDetailFields(row.fields),
      ...(["pending", "succeeded", "failed"].includes(row.state ?? "") ? { state: row.state } : {}),
      ...(row.presentation === "product" && row.state === "succeeded" ? { presentation: "product" } : {}) };
  }
  if (kind === "preview-inspection") {
    const row = value as Extract<TimelineDetail, { kind: "preview-inspection" }>;
    if (typeof text === "string" && text.length <= 350 && typeof row.inspectionId === "string" &&
      /^[a-f0-9-]{36}$/.test(row.inspectionId) && typeof row.hasSource === "boolean")
      return { kind, text, inspectionId: row.inspectionId, hasSource: row.hasSource };
    return;
  }
  if (kind === "connector") {
    const row = value as ConnectorTimelineDetail;
    if (typeof text !== "string" || text.length > 600 || !["Google Search Console", "GitHub API"].includes(row.connector) ||
      !/^[a-f\d]{24}$/.test(row.connectionId) || typeof row.connectionName !== "string" || row.connectionName.length > 120 ||
      !["GET", "POST", "PUT"].includes(row.method) || typeof row.path !== "string" || row.path.length > 1000 ||
      !(row.connector === "GitHub API" ? /^\/(?:user\/repos(?:\?|$)|repos\/[A-Za-z0-9_.%-]+\/[A-Za-z0-9_.%-]+(?:\/|\?|$))/.test(row.path) : /^\/(?:webmasters\/v3\/sites|siteVerification\/v1\/|v1\/urlInspection\/index:inspect$)/.test(row.path))) return;
    // The gateway builds this body, but historical/wire values still get an explicit allowlist.
    const raw = row.body as { site?: { type?: string; identifier?: string }; verificationMethod?: string } | undefined;
    let body: unknown = raw?.site?.type === "SITE" && typeof raw.site.identifier === "string" && /^https?:\/\//.test(raw.site.identifier) && raw.site.identifier.length < 500
      ? { site: { type: "SITE", identifier: raw.site.identifier }, ...(raw.verificationMethod === "META" ? { verificationMethod: "META" } : {}) } : undefined;
    if (row.path.endsWith("/searchAnalytics/query") && row.body && typeof row.body === "object") {
      const query = row.body as Record<string, unknown>;
      if (typeof query.startDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(query.startDate) &&
        typeof query.endDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(query.endDate) &&
        Array.isArray(query.dimensions) && query.dimensions.every(value => ["query", "page", "country", "device", "date"].includes(String(value)))) {
        body = { startDate: query.startDate, endDate: query.endDate, dimensions: query.dimensions.slice(0, 5),
          rowLimit: typeof query.rowLimit === "number" ? query.rowLimit : undefined, startRow: typeof query.startRow === "number" ? query.startRow : undefined,
          type: ["web", "image", "video", "news"].includes(String(query.type)) ? query.type : undefined };
      }
    }
    if (row.path === "/v1/urlInspection/index:inspect") {
      const { inspectionUrl } = (row.body ?? {}) as { inspectionUrl?: unknown };
      if (typeof inspectionUrl === "string" && inspectionUrl.length <= 2048 && /^https?:\/\//.test(inspectionUrl)) {
        try {
          const url = new URL(inspectionUrl);
          if (!url.username && !url.password && !url.search && !url.hash) body = { inspectionUrl: url.href };
        } catch { /* Ignore malformed historical details. */ }
      }
    }
    if (row.connector === "GitHub API" && row.body && typeof row.body === "object") {
      body = Object.fromEntries(Object.entries(row.body).filter(([key, value]) => ["title", "body", "head", "base"].includes(key) && typeof value === "string").map(([key, value]) => [key, (value as string).slice(0, key === "body" ? 10000 : 256)]));
    }
    // Only public protocol headers are retained. Authorization/cookies can never
    // enter history through a raw request object or a historical event.
    const headers: Record<string, string> = {};
    if (row.headers?.Accept === "application/vnd.github+json" || row.headers?.Accept === "application/json") headers.Accept = row.headers.Accept;
    if (row.headers?.['Content-Type'] === "application/json") headers['Content-Type'] = "application/json";
    return { kind, text, connector: row.connector, connectionId: row.connectionId, connectionName: row.connectionName,
      method: row.method, path: row.path, body, outcome: typeof row.outcome === "string" ? row.outcome.slice(0, 600) : undefined,
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(["pending", "reconnect", "succeeded", "failed"].includes(row.state ?? "") ? { state: row.state } : {}) };
  }
  if ((kind === "command" || kind === "sql" || kind === "note") && typeof text === "string" && text.trim() && text.length <= (kind === "command" ? 6100 : 1400))
    return { kind, text };
}

const labels: Record<string, string> = {
  inspect_preview: "Inspected preview",
  get_website_import: "Read website import", read_imported_page: "Read approved page",
  list_import_assets: "Prepared website images", request_import_pages: "Requested page review",
  list_connections: "Listed connections", list_app_connectors: "Listed app connectors",
  ...stripeTimelineLabels,
  ...shopifyTimelineLabels,
  get_connection_configuration: "Read connection settings", call_gateway_connection: "Called connector gateway",
  get_project_traffic: "Read visitor analytics",
  publish_current_project: "Publish project", resume_approved_action: "Resume approved action",
  get_context: "Understanding the project",
  create_tasks: "Creating tasks", add_task: "Adding a task", update_task: "Updating a task",
  move_task: "Reordering tasks", remove_task: "Removing a task", remove_all_tasks: "Clearing tasks",
  list_files: "Explored project files", read_file: "Read a file",
  write_file: "Edited a file", create_file: "Created a file", replace_in_file: "Edited a file",
  append_to_file: "Edited a file", delete_file: "Deleted a file", move_file: "Moved a file",
  run_shell_command: "Ran command", build_project: "Checked the build",
  set_app_name: "Named the project", ask_build_questions: "Asked for clarification",
  ask_planning_questions: "Asked planning questions", import_remote_image: "Imported an image",
  get_app_database_capabilities: "Checked database capabilities", get_app_database_schema: "Inspected Bump AI Database schema",
  setup_app_database: "Set up the database", plan_app_database_access: "Planned database access",
  apply_app_database_migration: "Modified database", query_app_database: "Queried database",
  mutate_app_database: "Updated database records", manage_app_database: "Managed the database",
  test_app_database_access: "Tested database permissions", verify_app_backend: "Verified the app backend",
  setup_app_auth: "Set up app sign-in", configure_app_auth: "Configured app sign-in",
  manage_app_users: "Managed app users", get_app_backend_logs: "Checked backend logs",
  inspect_app_backend_usage: "Checked backend usage", get_app_functions: "Inspected app functions",
  setup_app_functions: "Set up app functions", deploy_app_function: "Deployed an app function",
  invoke_app_function: "Ran an app function", manage_app_functions: "Managed app functions",
  manage_app_jobs: "Managed background jobs", get_app_security_findings: "Reviewed security findings",
  manage_app_security_finding: "Updated a security finding", scan_app_security: "Checked app security",
  get_supabase_schema: "Inspected Supabase schema", import_supabase_examples: "Imported Supabase examples",
  setup_supabase_auth: "Set up Supabase sign-in", setup_supabase_data: "Updated Supabase database integration",
};

export function runToolLabel(name: string): string | undefined {
  return Object.hasOwn(labels, name) ? labels[name] : undefined;
}

const fileLabel = /^(Read|Reading|Edited|Editing|Created|Deleted|Moved) `?((?:[\w.@()+$-]+\/)*[\w.@()+$-]+\.[\w-]+)`?$/;
export function timelineFile(label: string) {
  const match = fileLabel.exec(label);
  return match && match[2].length <= 180 ? { verb: match[1], path: match[2] } : undefined;
}

export function cleanTimeline<T extends RunTimelineEntry>(entries: readonly T[]): T[] {
  const rows = entries.flatMap(entry => {
    const raw = entry.label.trim();
    if (!raw || /^(?:Thinking\s*(?:[·-]\s*\d+s)?|Working on the app|Generating images|Verifying the app)$/i.test(raw)) return [];
    const tool = /^Tool executed:\s*([\w-]+)$/i.exec(raw)?.[1];
    const label = tool ? runToolLabel(tool) : /^Ran shell command$/i.test(raw) ? "Ran command" : raw;
    if (!label || /^Tool executed:|^Running shell command$/i.test(label)) return [];
    if (label === "Updated product" && entry.detail?.kind === "shopify" &&
      (entry.status === "failed" || entry.detail.state === "failed")) {
      return [{ ...entry, label: "Shopify product update failed", detail: {
        ...entry.detail, text: entry.detail.text || "The previous update did not record a failure reason. Check the product in Shopify before retrying.",
      } }];
    }
    if (entry.status !== "failed" && /^(?:Inspected database schema|Checked database capabilities|Planned database access)$/.test(label)) return [];
    const oldCommand = /^Ran (pwd|ls(?: -la)?|git status(?: --short)?|git diff(?: --stat)?|(?:npm|bun) run (?:build|test|lint|typecheck))$/.exec(label);
    if (oldCommand) return [{ ...entry, label: "Ran command", detail: { kind: "command" as const, text: oldCommand[1] } }];
    return [{ ...entry, label }];
  });
  const files = new Set(rows.map(entry => entry.label));
  return rows.filter((entry, index) => {
    if (/^(?:Reading|Editing) /.test(entry.label) &&
      files.has(entry.label.replace(/^Reading /, "Read ").replace(/^Editing /, "Edited "))) return false;
    const prior = rows[index - 1];
    // Separate invocations must remain visible, even when they have the same
    // operation description or happen within a few milliseconds.
    if ([entry.detail?.kind, prior?.detail?.kind].some(kind => kind === "resend-connected" || kind === "connector" || kind === "stripe" || kind === "shopify")) return true;
    return entry.label !== prior?.label || entry.detail?.text !== prior.detail?.text || entry.status !== prior.status ||
      Math.abs(Date.parse(entry.timestamp) - Date.parse(prior.timestamp)) > 1500;
  });
}
