import { shopifyPermissions } from './shopify';
import { stripePermissions } from './stripe-payments';

export const projectPermissions = [
  { key: 'createProject', title: 'Creating projects', description: 'Ask before starting a new project from a build prompt. Builds use workspace credits.' },
  { key: 'publishProject', title: 'Publishing from the Builder', description: 'Ask before the agent publishes your current project at your request.' },
] as const;

export const cloudPermissions = [
  { key: 'readDatabase', title: 'Read database', description: 'Inspect tables, schema, and records in the project database.' },
  { key: 'securityChecks', title: 'Run security checks', description: 'Check database access rules and run automated security scans.' },
  { key: 'modifyDatabase', title: 'Modify database', description: 'Set up the database or change its schema and access policies.' },
  { key: 'changeData', title: 'Change data', description: 'Insert, update, or remove records in project tables.' },
  { key: 'configureAuth', title: 'Configure auth', description: 'Set up sign-in, registration policies, and app account access.' },
  { key: 'readLogs', title: 'Read backend logs', description: 'Inspect database history and logs from functions and jobs.' },
  { key: 'readProjectInfo', title: 'Read project info', description: 'Inspect project configuration and backend status.' },
] as const;

export const agentPermissions = [...projectPermissions, ...cloudPermissions, ...stripePermissions, ...shopifyPermissions] as const;
export type AgentPermissionKey = typeof agentPermissions[number]['key'];
export type AgentPermissionChoice = 'ask' | 'allow' | 'deny';
export type AgentPermissions = Record<AgentPermissionKey, AgentPermissionChoice>;
export const defaultAgentPermissions: AgentPermissions = {
  ...Object.fromEntries(shopifyPermissions.map(({ key }) => [key, 'ask' as const])) as Record<typeof shopifyPermissions[number]['key'], 'ask'>,
  createProject: 'allow', publishProject: 'ask',
  readDatabase: 'allow', securityChecks: 'allow', modifyDatabase: 'allow', changeData: 'allow',
  configureAuth: 'allow', readLogs: 'allow', readProjectInfo: 'allow',
  enableStripe: 'ask', recommendPaymentProvider: 'ask', stripeCreateProduct: 'ask', stripeBatchCreateProducts: 'ask',
  stripeCreatePrice: 'ask', stripeCheckGoLive: 'ask', stripeEditWebhook: 'ask',
  stripeGetAccountInfo: 'ask', stripeApiSearch: 'ask', stripeApiDetails: 'ask', stripeApiRead: 'ask',
};

export const agentPermissionsPath = (workspaceId: string) => '/api/workspaces/' + encodeURIComponent(workspaceId) + '/agent-permissions';

export function builderApprovalResumeId(prompt: unknown): string | undefined {
  if (typeof prompt === 'string') return /^Resume approved Builder action ([a-f\d]{24})\.$/.exec(prompt.trim())?.[1];
}

export function builderPublishRequest(prompt: string): { subdomain?: string } | undefined {
  const match = /^(?:please\s+)?(?:re)?publish(?:\s+(?:(?:this|the|my|current|latest)\s+)?(?:project|app|site|website|changes|build))?(?:\s+as\s+([a-z0-9][a-z0-9-]{1,48}[a-z0-9]))?[.!]?$/i.exec(prompt.trim());
  if (match) return { subdomain: match[1]?.toLowerCase() };
}

const toolPermissions: Partial<Record<string, AgentPermissionKey>> = {
  ...Object.fromEntries(shopifyPermissions.map(({ tool, key }) => [tool, key])),
  shopify_add_product_images: 'shopifyUpdateProduct',
  publish_current_project: 'publishProject',
  enable_stripe: 'enableStripe', recommend_payment_provider: 'recommendPaymentProvider',
  stripe_create_product: 'stripeCreateProduct', stripe_batch_create_products: 'stripeBatchCreateProducts',
  stripe_create_price: 'stripeCreatePrice', stripe_check_go_live: 'stripeCheckGoLive', stripe_edit_webhook: 'stripeEditWebhook',
  stripe_get_account_info: 'stripeGetAccountInfo', stripe_api_search: 'stripeApiSearch', stripe_api_details: 'stripeApiDetails',
  stripe_api_read: 'stripeApiRead', stripe_list_catalog: 'stripeApiRead',
  get_app_database_schema: 'readDatabase', query_app_database: 'readDatabase',
  test_app_database_access: 'securityChecks', scan_app_security: 'securityChecks', verify_app_backend: 'securityChecks',
  setup_app_database: 'modifyDatabase', apply_app_database_migration: 'modifyDatabase',
  mutate_app_database: 'changeData',
  setup_app_auth: 'configureAuth', configure_app_auth: 'configureAuth',
  get_app_backend_logs: 'readLogs',
  get_context: 'readProjectInfo', inspect_app_backend_usage: 'readProjectInfo',
};

export function agentPermissionForTool(tool: string, input?: Record<string, unknown>): AgentPermissionKey | undefined {
  if (tool === 'manage_app_users') return ['list', 'get'].includes(String(input?.action)) ? 'readDatabase' : 'configureAuth';
  if (tool === 'manage_app_database') return ['backup', 'export'].includes(String(input?.action)) ? 'readDatabase' : 'readProjectInfo';
  if (tool === 'scan_app_security' && input?.action === 'status') return 'readProjectInfo';
  return Object.hasOwn(toolPermissions, tool) ? toolPermissions[tool] : undefined;
}
