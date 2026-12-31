import { isShopifyTool, readShopifyFields, type ShopifyField } from './shopify';

export const SEARCH_CONSOLE_ID = "google_search_console";
export const projectConnectorNames = { resend: 'Resend', stripe: "Stripe", shopify: "Shopify", github: "GitHub API", google_search_console: "Google Search Console" } as const;
export type ProjectConnectorId = keyof typeof projectConnectorNames;
export function readProjectConnectorIds(value: unknown): ProjectConnectorId[] {
  if (!Array.isArray(value)) return [];
  return (Object.keys(projectConnectorNames) as ProjectConnectorId[]).filter(id => value.includes(id));
}
export const GOOGLE_SCOPES = [
  { id: "https://www.googleapis.com/auth/webmasters.readonly", label: "Read search performance for verified sites", required: true },
  { id: "https://www.googleapis.com/auth/webmasters", label: "Manage Search Console properties and sitemaps", required: false },
  { id: "https://www.googleapis.com/auth/siteverification.verify_only", label: "Verify ownership of the published site", required: false },
] as const;
export const normalizeGoogleScope = (scope: string) => scope === "https://www.googleapis.com/auth/siteverification" ? GOOGLE_SCOPES[2].id : scope;
export const SEARCH_CONSOLE_SETUP_PROMPT = "Set up Google Search Console for this project's published website. List the available connections and app connectors, check property access, prepare ownership verification, and submit a valid published sitemap when possible. Use the connector gateway tools. Request missing permissions or approval through their cards. Inspect project guidance and existing SEO files before changing code. Do not publish changes automatically; explain what needs publishing and wait for me.";
export type GatewayOperation = "sites" | "search" | "inspect_url" | "sitemaps" | "verification_token" | "verify" | "submit_sitemap";
export interface ConnectorSearchQuery {
  startDate?: string; endDate?: string; dimensions?: ("query" | "page" | "country" | "device" | "date")[];
  rowLimit?: number; startRow?: number; searchType?: "web" | "image" | "video" | "news";
}
export interface ConnectorConnection {
  id: string; name: string; ownerId: string; ownerName: string; mine: boolean;
  scopes: string[]; selectedScopes: string[]; status: "connected" | "reconnect" | "disabled";
  sharing: "private" | "people" | "workspace"; sharedWith: { userId: string; name: string; email: string }[];
  approval: "ask" | "allow"; enabled: boolean;
  projects: { id: string; name: string; current: boolean }[];
}
export interface ConnectorState {
  configured: boolean; published: boolean; canManage: boolean; canCreate?: boolean; currentId?: string;
  connections: ConnectorConnection[];
  members: { userId: string; name: string; email: string }[];
}
interface ConnectionActionRequest { tool?: string; id: string; kind: "reconnect" | "approval" | "agent-approval" | "resend-approval" | "github-approval" | "github-reconnect"; connectionId: string; name: string; scopes?: string[]; description: string; method?: string; path?: string; shopifyFields?: ShopifyField[] }
export interface ConnectorLinkRequest { setup?: 'new' | 'existing'; id: string; kind: "link"; connector: ProjectConnectorId; name: string; description: string }
export type ConnectorRequest = ConnectionActionRequest | ConnectorLinkRequest;
export interface ConnectorLinkState {
  status: "pending" | "linked" | "skipped" | "expired";
  canCreate: boolean;
  connections: { id: string; name: string; visibility: "private" | "shared" }[];
}
export function readConnectorRequest(value: unknown): ConnectorRequest | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as ConnectorRequest;
  if (typeof row.id !== "string" || !/^[a-f\d]{24}$/.test(row.id) || typeof row.name !== "string" || row.name.length > 120 ||
    typeof row.description !== "string" || row.description.length > 600) return;
  if (row.kind === "link") {
    if (!Object.hasOwn(projectConnectorNames, row.connector)) return;
    return { id: row.id, kind: "link", connector: row.connector, name: projectConnectorNames[row.connector], description: row.description,
      ...(row.connector === 'shopify' && (row.setup === 'new' || row.setup === 'existing') ? { setup: row.setup } : {}) };
  }
  if (typeof row.connectionId !== "string" || !/^[a-f\d]{24}$/.test(row.connectionId) ||
    !["reconnect", "approval", "agent-approval", "resend-approval", "github-approval", "github-reconnect"].includes(row.kind)) return;
  return { id: row.id, kind: row.kind, connectionId: row.connectionId, name: row.name, description: row.description,
    tool: typeof row.tool === 'string' && /^[a-z_]{1,55}$/.test(row.tool) ? row.tool : undefined,
    ...(row.kind === 'agent-approval' && isShopifyTool(row.tool ?? '') && row.shopifyFields ? { shopifyFields: readShopifyFields(row.shopifyFields) } : {}),
    scopes: Array.isArray(row.scopes) ? row.scopes.filter(scope => typeof scope === 'string').map(normalizeGoogleScope).filter(scope => GOOGLE_SCOPES.some(item => item.id === scope)) : [],
    method: typeof row.method === "string" && /^(GET|POST|PUT)$/.test(row.method) ? row.method : undefined,
    path: typeof row.path === "string" && row.path.startsWith("/") && row.path.length < 1000 ? row.path : undefined };
}
