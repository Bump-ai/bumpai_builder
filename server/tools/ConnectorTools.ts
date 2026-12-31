import { requestResendSend } from '../services/resend/approval.js';
import { resendInventory } from '../services/resend/connections.js';
import { resendCommand } from '../services/resend/broker.js';
import path from "node:path";
import { databaseActor } from "../services/app-database/service.js";
import { connectorState, gatewayCall, gatewayOperations } from "../services/seo/connector.js";
import type { GatewayOperation, ConnectorSearchQuery } from "../../src/lib/builder/connectors.js";
import { appConnectorIds, listAppConnectors } from "./AppConnectorCatalog.js";
import { githubApiState, githubGatewayCall, githubOperations, type GitHubGatewayInput } from '../services/github/gateway.js';
import { requestConnectorLink } from '../services/connectorLinkRequests.js';
import { publicSeoUrl } from '../services/seo/projectReview.js';

export function createConnectorTools(workingDir: string, userId?: string, getRegisteredTools?: () => readonly string[]) {
  const projectId = path.basename(workingDir).replace(/^project-/, "");
  const names = ["list_connections", "list_app_connectors", "get_connection_configuration", "call_gateway_connection"] as const;
  return names.map(name => ({
    name,
    description: name === "call_gateway_connection"
      ? "Use a named connector operation. Omit connectionId to use the project link or request a link card when none is usable. Call this only when the user’s task needs external data or an external action. A connector mention is context. When the tool returns a link, reconnect, or approval card, wait for the user."
      : name === "list_connections" ? "List Resend, Search Console and GitHub API connections this user can use and their project links. Call this before using a connector."
      : name === "list_app_connectors" ? "Read this project's current connector statuses. Pass connector_id for one connector's tools, operations and setup instructions. Does not require reading project files."
      : "Read a connection's granted permissions, selected scopes, approval policy and links. Never returns credentials.",
    toGeminiFunction() {
      return { name: this.name, description: this.description, parameters: { type: "object",
        properties: name === "call_gateway_connection" ? { connectionId: { type: "string", description: "Optional ID of the connection already linked to this project. Omit to let the user choose if a link is needed." }, operation: { type: "string", enum: [...Object.keys(gatewayOperations), ...Object.keys(githubOperations), 'resend_configuration', 'resend_domains', 'resend_send'] },
          email: { type: 'object', description: 'For resend_send only. The user reviews this plain-text email before sending.', properties: { from: { type: 'string' }, to: { type: 'string' }, subject: { type: 'string' }, text: { type: 'string' } }, required: ['from','to','subject','text'], additionalProperties: false },
          github: { type: "object", description: "Arguments for github_* operations. Use list_app_connectors with connector_id github to discover operations. Repository owner and repo are required except when listing repositories. Writes require an approval card by default.", properties: {
            owner: { type: "string" }, repo: { type: "string" }, number: { type: "integer" }, path: { type: "string" }, ref: { type: "string", description: "Branch or commit for github_commits and github_file; omitted means the default branch." }, page: { type: "integer" }, state: { type: "string", enum: ["open", "closed", "all"] }, title: { type: "string" }, body: { type: "string" }, head: { type: "string" }, base: { type: "string" },
          }, additionalProperties: false },
          inspectionUrl: { type: "string", description: "Only for inspect_url. A canonical absolute URL on this project's public site, or a root-relative path. Defaults to the homepage. Omit fragments and query strings." },
          query: { type: "object", description: "Only for search. Dates are inclusive YYYY-MM-DD. Up to 490 days of available history. Use dimensions:[] for ungrouped totals, or query/page/country/device/date breakdowns. Fetch comparison ranges separately. Max 500 rows per request; paginate with startRow.",
            properties: { startDate: { type: "string", description: "Inclusive start date in Google's Pacific time zone." }, endDate: { type: "string", description: "Inclusive end date in Google's Pacific time zone." },
              dimensions: { type: "array", items: { type: "string", enum: ["query", "page", "country", "device", "date"] } },
              rowLimit: { type: "integer" }, startRow: { type: "integer" }, searchType: { type: "string", enum: ["web", "image", "video", "news"] } }, additionalProperties: false } }
          : name === "get_connection_configuration" ? { connectionId: { type: "string" } }
          : name === "list_app_connectors" ? { connector_id: { type: "string", enum: appConnectorIds, description: "Omit for the project inventory. Supply an ID for details." } } : {},
        required: name === "call_gateway_connection" ? ["operation"] : name === "get_connection_configuration" ? ["connectionId"] : [], additionalProperties: false } };
    },
    async execute(input: Record<string, unknown>) {
      const actor = await databaseActor(projectId, userId);
      if (name === "call_gateway_connection") {
        const operation = input.operation;
        if (typeof operation !== 'string') return { success: false, error: 'Choose a supported connector operation.' };
        if (operation === 'resend_configuration' || operation === 'resend_domains' || operation === 'resend_send') {
          const state = await resendInventory(String(actor.project.workspaceId), actor.userId, actor.projectId);
          const account = state.connections.find(item => item.id === state.currentId && !item.reconnect);
          if (!account) return requestConnectorLink(actor.project, actor.userId, 'resend', 'Connect your Resend account to send email from this project.');
          if (input.connectionId && input.connectionId !== account.id) return { success: false, error: 'Use this project’s linked Resend connection.' };
          if (operation === 'resend_send') return requestResendSend(actor.projectId, String(actor.project.workspaceId), actor.userId, account.id, input.email);
          if (operation === 'resend_domains') return { success: true, connector: 'resend', ...(await resendCommand('domains', { projectId: actor.projectId, userId: actor.userId })) };
          return { success: true, connector: 'resend', connection: account, instructions: 'Read list_app_connectors for resend to integrate sending in a server Function. The credential stays in the broker.' };
        }
        if (Object.hasOwn(githubOperations, operation)) {
          const state = await githubApiState(actor.project, actor.userId);
          const linked = state.connections.find(item => item.id === state.currentId);
          if (!linked) return requestConnectorLink(actor.project, actor.userId, 'github', githubOperations[operation as keyof typeof githubOperations].description);
          if (input.connectionId && input.connectionId !== linked.id) return { success: false, error: 'Use the GitHub API connection linked to this project.' };
          return githubGatewayCall(actor.project, actor.userId, linked.id, operation, input.github as GitHubGatewayInput | undefined);
        }
        if (!Object.hasOwn(gatewayOperations, operation)) return { success: false, error: 'Choose a supported connector operation.' };
        if (operation !== 'sites' && !publicSeoUrl(actor.project)) return { success: false, error: 'A published project URL is required for this Search Console operation. The sites operation can list verified properties before publishing.' };
        const state = await connectorState(actor.project, actor.userId);
        const linked = state.connections.find(item => item.id === state.currentId);
        if (!linked) return requestConnectorLink(actor.project, actor.userId, 'google_search_console', gatewayOperations[operation as GatewayOperation].description);
        if (input.connectionId && input.connectionId !== linked.id) return { success: false, error: 'Use the Search Console connection linked to this project.' };
        return gatewayCall(actor.project, actor.userId, linked.id, operation as GatewayOperation, input.query as ConnectorSearchQuery | undefined, input.inspectionUrl as string | undefined);
      }
      if (name === "list_app_connectors") return listAppConnectors(actor, input.connector_id, getRegisteredTools?.());
      const [state, github, resend] = await Promise.all([connectorState(actor.project, actor.userId), githubApiState(actor.project, actor.userId), resendInventory(String(actor.project.workspaceId), actor.userId, actor.projectId).catch(() => ({ connections: [], currentId: undefined }))]);
      const connections = [...state.connections.map(({ sharedWith: _people, ...connection }) => ({ ...connection, connector: 'google_search_console' })), ...github.connections, ...resend.connections];
      if (name === "get_connection_configuration") {
        const connection = connections.find(item => item.id === input.connectionId);
        return connection ? { success: true, connection, ...(connection.connector === 'github' ? { sync: github.sync } : {}) } : { success: false, error: "This connection is not available to your account." };
      }
      return { success: true, connections, currentId: state.currentId, githubCurrentId: github.currentId, resendCurrentId: resend.currentId, githubSync: github.sync, configured: state.configured, published: state.published };
    },
  }));
}
