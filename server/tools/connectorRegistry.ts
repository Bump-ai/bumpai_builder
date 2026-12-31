import type { GenerationDatabaseMode } from '../services/supabase/generation-policy.js';
import type { SupabaseExampleImportCapability } from '../services/supabase/SupabaseExampleImport.js';
import { GetSupabaseSchemaTool } from './GetSupabaseSchemaTool.js';
import { ImportSupabaseExamplesTool } from './ImportSupabaseExamplesTool.js';
import { SetupSupabaseAuthTool } from './SetupSupabaseAuthTool.js';
import { SetupSupabaseDataTool } from './SetupSupabaseDataTool.js';
import { createShopifyTools } from './ShopifyTools.js';
import { createStripePaymentTools } from './StripePaymentTools.js';
import { createConnectorTools } from './ConnectorTools.js';

interface ConnectorRun {
  databaseMode: GenerationDatabaseMode;
  workingDir: string;
  userId?: string;
  exampleImportCapability?: SupabaseExampleImportCapability;
}

const connectorRegistry = [
  {
    name: 'Shopify', capabilities: 'store authorization, products, variants, discounts, and hosted checkout from preview',
    isUsable: (run: ConnectorRun) => Boolean(run.userId),
    createTools: (run: ConnectorRun) => createShopifyTools(run.workingDir, run.userId),
    guidance: () => 'Use list_app_connectors with connector_id: shopify. If setup is unclear ask Create a new store or Connect existing store. Use enable_shopify for setup and stop for its approval and authorization cards. On a successful authorization continuation, call shopify_connection_status, then continue the original request without restarting setup. Use shopify_get_shop_domain, shopify_get_storefront_token and shopify_setup_storefront when building the storefront. Use hosted checkout in a new tab. Review requested catalog writes and never repeat completed mutations.',
  },
  {
    name: 'Stripe', capabilities: 'test and live Checkout, products, prices, payments dashboard and signed webhooks',
    isUsable: (run: ConnectorRun) => Boolean(run.userId),
    createTools: (run: ConnectorRun) => createStripePaymentTools(run.workingDir, run.userId),
    guidance: () => 'Use list_app_connectors with connector_id: stripe. After the secure key card, verify the linked account with stripe_get_account_info. Use the Stripe catalog search, details and read tools followed by setup_stripe_checkout. Keep keys out of chat and generated code. Use test mode in preview and wait for each requested approval.',
  },
  {
    name: 'Google Search Console',
    capabilities: 'published-site search performance, URL inspection, ownership verification and sitemap submission',
    isUsable: (run: ConnectorRun) => Boolean(run.userId),
    createTools: (run: ConnectorRun, getRegisteredTools?: () => readonly string[]) => createConnectorTools(run.workingDir, run.userId, getRegisteredTools),
    guidance: (_run: ConnectorRun) => 'Check live status and setup with list_app_connectors using connector_id: google_search_console. For user-owned email use connector_id: resend and call resend_configuration.',
  },
  {
    name: 'Supabase',
    capabilities: 'managed tables and app-user sign-in',
    isUsable: (run: ConnectorRun) => run.databaseMode === 'supabase',
    createTools(run: ConnectorRun) {
      return [
        new GetSupabaseSchemaTool(run.workingDir, run.userId),
        new SetupSupabaseDataTool(run.workingDir, run.userId),
        new SetupSupabaseAuthTool(run.workingDir, run.userId),
        ...(run.exampleImportCapability
          ? [new ImportSupabaseExamplesTool(run.workingDir, run.userId, run.exampleImportCapability)]
          : []),
      ];
    },
    guidance(run: ConnectorRun) {
      const instructions = 'For persistent data, inspect get_supabase_schema, then use setup_supabase_data. Use setup_supabase_auth for requested visitor login or workflows that require signed-in record ownership. Follow the generated integration and verify authorized and denied operations. For requested server or scheduled work, deploy_app_function with exact user/service table grants, setup_app_functions for browser calls, and manage_app_jobs for schedules. Supabase Functions use individual CRUD requests; update/delete require filters:{id}.';
      return run.exampleImportCapability
        ? instructions + ' The creator approved copying public examples. Inspect source and schema, and use import_supabase_examples for matching verified public_read tables.'
        : instructions;
    },
  },
];

export function resolveUsableConnectors(run: ConnectorRun, getRegisteredTools?: () => readonly string[]) {
  return connectorRegistry.filter(connector => connector.isUsable(run)).map(connector => ({
    name: connector.name,
    capabilities: connector.capabilities,
    tools: connector.createTools(run, getRegisteredTools),
    guidance: connector.guidance(run),
  }));
}

export type UsableConnector = Pick<ReturnType<typeof resolveUsableConnectors>[number], 'name' | 'capabilities' | 'guidance'>;
