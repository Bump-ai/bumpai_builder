/** Shared by OAuth and the reviewable Shopify app configuration generator. */
export const shopifyApiVersion = '2026-10';
export const shopifyCallbackPath = '/api/integrations/shopify/callback';
export const shopifyInstallPath = '/api/integrations/shopify/install';
export const shopifyPublicCallbackPath = '/api/integrations/shopify/public-callback';
export const shopifyWebhookPath = '/api/integrations/shopify/webhooks';
export const shopifyScopes = [
  'write_products', 'write_files', 'write_discounts', 'read_publications', 'write_publications',
  'unauthenticated_read_product_listings', 'unauthenticated_read_checkouts', 'unauthenticated_write_checkouts',
] as const;

export function shopifyAppConfiguration(origin: string, clientId: string, name: string, publicApp = false) {
  const url = new URL(origin);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error('Use an HTTPS app origin or a local loopback HTTP origin, without a path or credentials.');
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(clientId) || !name.trim() || name.length > 100)
    throw new Error('Provide the app’s public client ID and a short app name. Never provide its client secret.');
  return {
    client_id: clientId, name: name.trim(), application_url: url.origin + shopifyInstallPath, embedded: false,
    access_scopes: { scopes: shopifyScopes.join(','), use_legacy_install_flow: true },
    auth: { redirect_urls: [url.origin + (publicApp ? shopifyPublicCallbackPath : shopifyCallbackPath)] },
    webhooks: { api_version: shopifyApiVersion, subscriptions: publicApp ? [
      { compliance_topics: ['customers/data_request', 'customers/redact', 'shop/redact'], uri: url.origin + shopifyWebhookPath },
      { topics: ['app/uninstalled'], uri: url.origin + shopifyWebhookPath },
    ] : [] },
  };
}
