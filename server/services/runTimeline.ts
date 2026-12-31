import { runToolLabel, timelineFile, readTimelineDetail, type TimelineDetail } from '../../src/lib/builder/run-timeline.js';
import { isShopifyTool, shopifyActionFields, shopifyDomain } from '../../src/lib/builder/shopify.js';
import { isStripeTimelineTool, stripeDetailFields } from '../../src/lib/builder/stripe-payments.js';

export function publicShellCommand(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const command = value.trim();
  if (!command) return;
  if (command.length <= 32_000 && !/^(?:env|printenv|set|export|echo|printf)\b/.test(command) &&
    !/\bcat\s+[^\n]*(?:\.env|\.pem|\.key)\b/.test(command)) {
    const redacted = command
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '[private key hidden]')
      .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:'"]+:[^\s/@'"]+@/gi, '$1[credentials hidden]@')
      .replace(/((?:Authorization|Proxy-Authorization):\s*)(?:Bearer|Basic)\s+[^\s'"]+/gi, '$1[hidden]')
      .replace(/((?:--user|-u|--data(?:-raw|-binary)?|-d)\s+)(?:"[^"]*"|'[^']*'|[^\s;&|]+)/g, '$1[hidden]')
      .replace(/\b[A-Z_][A-Z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;&|]+)/g, '[environment value hidden]')
      .replace(/((?:--?|\b)(?:api[_-]?key|access[_-]?token|password|passwd|secret|client[_-]?secret|token|authorization)\s*(?:=|:|\s)\s*)(?:"[^"]*"|'[^']*'|[^\s,;&|]+)/gi, '$1[hidden]')
      .replace(/(["'](?:api[_-]?key|access[_-]?token|password|secret|client[_-]?secret|token|authorization)["']\s*:\s*)(?:"[^"]*"|'[^']*')/gi, '$1"[hidden]"')
      .replace(/\bre_[\w-]{12,}\b/g, '[Resend credential hidden]')
      .replace(/\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[token hidden]')
      .replace(/\b(?:(?:sk|rk)_(?:test|live)_|whsec_)[A-Za-z0-9]{10,}\b/g, '[Stripe credential hidden]')
      .replace(/\b(?:sk-|AIza)[A-Za-z0-9_-]{20,}\b/g, '[key hidden]')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
    return redacted.slice(0, 6000) + (redacted.length > 6000 ? '\n[command shortened]' : '');
  }
  // Commands that dump the environment or private files keep a redacted prefix.
  const words = command.replace(/^cd \/app\s*&&\s*/, '').slice(0, 300).split(/\s+/);
  const program = words.shift() || '';
  if (!/^(?:node|python3?|npm|bun|pnpm|yarn|npx|git|ls|cat|head|tail|find|rg|grep|sed|awk|curl|wget|bash|sh|echo|printf|test|timeout)$/.test(program))
    return 'Shell command [arguments hidden]';
  const prefix = [program];
  const safeWords = /^(?:run|test|build|lint|typecheck|check|install|exec|status|diff|--short|--stat|-e|-c|-lc|--help|--version|--noEmit)$/;
  while (words.length && prefix.length < 4 && safeWords.test(words[0])) prefix.push(words.shift()!);
  return prefix.join(' ') + ' [arguments hidden]';
}

export function publicSql(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 8000 || !/^\s*(SELECT|WITH|INSERT|UPDATE|DELETE)\b/i.test(value)) return;
  // Remove inline data, dollar-quoted blocks, and comments. Never include bind parameters or result rows.
  if (/\\|\x00|\/\*[\s\S]*\/\*[\s\S]*\*\//.test(value)) return;
  const tokens = /--[^\r\n]*|\/\*[\s\S]*?\*\/|(\$[A-Za-z_][A-Za-z_0-9]*\$|\$\$)[\s\S]*?\1|'(?:[^']|'')*'|"(?:""|[^"])*"|\$\d+|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b/gi;
  let cursor = 0;
  let safe = '';
  for (const match of value.matchAll(tokens)) {
    const start = match.index!;
    const plain = value.slice(cursor, start);
    if (/['"\x00$]|\/\*/.test(plain)) return;
    safe += plain;
    const token = match[0];
    safe += token.startsWith('--') || token.startsWith('/*') ? ' ' :
      /^\$\d+$/.test(token) || /^"[A-Za-z_][\w]*"$/.test(token) ? token : '?';
    cursor = start + token.length;
  }
  const remainder = value.slice(cursor);
  if (/['"\x00$]|\/\*/.test(remainder)) return;
  return (safe + remainder).trim().slice(0, 1400);
}

export function describeRunTool(name: string, args: Record<string, unknown> = {}): { label: string; detail?: TimelineDetail } | undefined {
  const label = runToolLabel(name);
  if (!label) return;
  if (name === 'call_gateway_connection') {
    if (args.operation === 'resend_configuration') return { label: 'Checked Resend connection' };
    if (args.operation === 'resend_domains') return { label: 'Listed Resend sender domains' };
    if (args.operation === 'resend_send') return { label: 'Requested Resend email approval' };
  }
  if (isShopifyTool(name)) return { label, detail: { kind: 'shopify', text: '', fields: shopifyActionFields(args),
    count: Array.isArray(args.products) ? args.products.length : Array.isArray(args.productIds) ? args.productIds.length : undefined } };
  if (isStripeTimelineTool(name)) return { label, detail: { kind: 'stripe', text: '', fields: stripeDetailFields(args) } };
  const input = args.filePath ?? args.file_path ?? args.path;
  if (typeof input === 'string') {
    const verb = ({ read_file: 'Read', write_file: 'Edited', create_file: 'Created', replace_in_file: 'Edited', append_to_file: 'Edited', delete_file: 'Deleted', move_file: 'Moved' } as Record<string, string>)[name];
    const path = input.replace(/^\/app\//, '');
    if (verb && timelineFile(`${verb} ${path}`) && !/(?:^|\/)\.(?:env|git|npmrc)|\.(?:pem|key)$/i.test(path)) return { label: `${verb} ${path}` };
  }
  if (name === 'run_shell_command') {
    const command = publicShellCommand(args.command);
    return { label, detail: command ? { kind: 'command', text: command } : undefined };
  }
  if (name === 'query_app_database' || name === 'mutate_app_database') {
    const sql = publicSql(args.sql);
    return { label, detail: sql ? { kind: 'sql', text: sql } : undefined };
  }
  if (name === 'import_supabase_examples' && safeIdentifier(args.table)) {
    return { label, detail: { kind: 'note', text: `Target: \`${args.table}\`.` } };
  }
  if (name === 'setup_supabase_data' && Array.isArray(args.tables)) {
    const names = args.tables.map(item => object(item).name).filter(safeIdentifier).slice(0, 8);
    if (names.length) return { label, detail: { kind: 'note', text: `Requested table setup: ${names.map(table => `\`${table}\``).join(', ')}.` } };
  }
  return { label };
}

const safeIdentifier = (value: unknown): value is string => typeof value === 'string' &&
  /^[a-z][a-z0-9_]{0,31}$/.test(value) && !/^(?:sb_secret_|sbp_|sk_)/.test(value);
const object = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : {};

export function stripeTimelineTool(name: string, output: unknown) {
  const approvedAction = object(output).approvedAction;
  if (name === 'resume_approved_action' && typeof approvedAction === 'string' && isStripeTimelineTool(approvedAction)) return approvedAction;
  return isStripeTimelineTool(name) ? name : undefined;
}

export function shopifyTimelineTool(name: string, output: unknown) {
  const approvedAction = object(output).approvedAction;
  if (name === 'resume_approved_action' && typeof approvedAction === 'string' && isShopifyTool(approvedAction)) return approvedAction;
  return isShopifyTool(name) ? name : undefined;
}

export function connectorTimelineResult(name: string, output: unknown, inputDetail?: TimelineDetail): TimelineDetail | undefined {
  const result = object(output);
  if (name === 'inspect_preview' && result.success === true) return readTimelineDetail({
    kind: 'preview-inspection', text: `${String(result.path).slice(0, 240)} · ${result.viewport === 'mobile' ? 'Mobile' : 'Desktop'}`,
    inspectionId: result.screenshotId, hasSource: result.hasSource,
  });
  if (['get_website_import', 'read_imported_page', 'list_import_assets', 'request_import_pages'].includes(name)) {
    if (result.success !== true) return { kind: 'note', text: String(result.error || 'Website reference unavailable.').slice(0, 600) };
    if (name === 'read_imported_page') return { kind: 'note', text: `Approved page: ${String(object(result.page).route || '/').slice(0, 500)}\nRead from the saved import; no website request was made.` };
    if (name === 'request_import_pages' && typeof result.reviewUrl === 'string' && /^\/dashboard\?websiteImport=[a-f0-9-]{36}$/.test(result.reviewUrl)) return { kind: 'note', text: `${Array.isArray(result.pages) ? result.pages.length : 0} additional pages available. [Review pages](${result.reviewUrl}) before importing.` };
    return { kind: 'note', text: name === 'list_import_assets' ? `Prepared ${Array.isArray(result.assets) ? result.assets.length : 0} verified local images.` : `${Array.isArray(result.pages) ? result.pages.length : 0} pages. Read-only website references; external functionality is not imported.` };
  }
  const shopifyTool = shopifyTimelineTool(name, result);
  if (shopifyTool) {
    const resumed = name === 'resume_approved_action';
    const value = resumed ? object(result.result) : result;
    const input = resumed ? readTimelineDetail(result.approvedDetail) : inputDetail;
    const state = value.status === 'awaiting_user' ? 'pending' : value.success === true ? 'succeeded' : 'failed';
    let fields = input?.kind === 'shopify' ? [...input.fields] : [];
    const outcomes = Array.isArray(value.results) ? value.results.map(object) : [];
    const successful = outcomes.filter(item => item.success === true).length;
    if (state === 'succeeded' && shopifyTool === 'shopify_get_product') {
      const product = object(value.product);
      const images = object(product.images).nodes;
      const variants = object(product.variants).nodes;
      fields = shopifyActionFields({ product: { ...product,
        images: Array.isArray(images) ? images.map(item => { const image = object(item); return { mediaId: image.id, url: image.url, alt: image.altText }; }) : [],
        variants: Array.isArray(variants) ? variants.map(item => { const variant = object(item), inventory = object(variant.inventoryItem); return {
          ...variant, tracked: inventory.tracked, requiresShipping: inventory.requiresShipping,
          weight: object(object(inventory.measurement).weight).value,
        }; }) : [],
      } });
    }
    if (state === 'succeeded' && shopifyTool === 'shopify_search_products')
      fields.push(...shopifyActionFields({ matches: object(value.products).nodes }));
    if (state === 'succeeded' && shopifyTool === 'shopify_list_collections') {
      const collections = object(value.collections).nodes;
      fields = shopifyActionFields({ collections: Array.isArray(collections) ? collections.map(item => {
        const collection = object(item);
        const { products, ...details } = collection;
        return { ...details, matches: object(products).nodes };
      }) : [] });
    }
    const imageUpdate = shopifyTool === 'shopify_add_product_images';
    if (imageUpdate && successful)
      fields.push(...shopifyActionFields({ uploadedImages: outcomes.filter(item => item.success === true)
        .map(item => ({ mediaId: item.mediaId, url: item.url, alt: item.alt || 'Not provided by Shopify' })) }));
    const connected = state === 'succeeded' && shopifyTool === 'shopify_connection_status';
    let text = state === 'pending' ? object(value.connectorRequest).kind === 'link' ? 'Waiting for Shopify authorization.' : 'Waiting for approval.'
      : state === 'failed' ? (typeof value.error === 'string' && value.error.trim()) || 'Shopify action did not complete.'
      : typeof value.domain === 'string' && shopifyDomain.test(value.domain) ? value.domain : '';
    if (outcomes.length && state !== 'succeeded') {
      const requested = imageUpdate ? fields.find(field => field.label === 'Images')?.groups?.length
        : input?.kind === 'shopify' ? input.count : undefined;
      text += ` ${successful} of ${requested ?? outcomes.length} ${imageUpdate ? 'images saved' : 'completed'}.`;
    }
    if (state === 'succeeded' && shopifyTool === 'shopify_check_readiness') text = typeof value.message === 'string' ? value.message : 'Shopify setup checked. Checkout is not verified.';
    return readTimelineDetail({ kind: 'shopify', text, fields, state, count: input?.kind === 'shopify' ? input.count : undefined,
      presentation: connected ? 'connected' : undefined });
  }
  const stripeTool = stripeTimelineTool(name, result);
  if (stripeTool) {
    const resumed = name === 'resume_approved_action';
    const value = resumed ? object(result.result) : result;
    const input = resumed ? readTimelineDetail(result.approvedDetail) : inputDetail;
    const fields = input?.kind === 'stripe' ? [...input.fields] : [];
    const state = value.status === 'awaiting_user' ? 'pending' : value.success === true ? 'succeeded' : 'failed';
    let text = '';
    if (state === 'pending') text = object(value.connectorRequest).kind === 'link' ? 'Waiting for user to enter Stripe key.' : 'Waiting for approval.';
    if (state === 'failed') text = typeof value.error === 'string' ? value.error : 'Stripe action did not complete.';
    if (state === 'succeeded' && stripeTool === 'enable_stripe') text = 'A test Stripe account is connected.';
    if (state === 'succeeded' && stripeTool === 'stripe_get_account_info') {
      if (typeof value.accountId === 'string' && /^acct_[A-Za-z0-9]+$/.test(value.accountId)) fields.push({ label: 'Account', value: value.accountId });
      if (typeof value.chargesEnabled === 'boolean') fields.push({ label: 'Charges enabled', value: value.chargesEnabled ? 'Yes' : 'No' });
    }
    if (state === 'succeeded' && stripeTool === 'stripe_api_search' && Array.isArray(value.operations)) {
      const operations = value.operations.map(row => object(row).operationId).filter(id => id === 'GetPrices' || id === 'GetProducts');
      fields.push({ label: 'Results', value: operations.join(', ') || 'No matching operations' });
    }
    if (state === 'succeeded' && stripeTool === 'stripe_check_go_live') {
      text = value.ready === true ? 'Stripe is ready for live payments.' : 'Live payments are not ready.';
      if (typeof value.reason === 'string') text += '\n' + value.reason;
      if (typeof value.published === 'boolean') text += '\nPublic site published: ' + (value.published ? 'Yes' : 'No');
      if (typeof value.signedWebhookReceived === 'boolean') text += '\nSigned webhook received: ' + (value.signedWebhookReceived ? 'Yes' : 'No');
    }
    if (state === 'succeeded' && stripeTool === 'stripe_edit_webhook' && Array.isArray(value.events)) {
      const eventCount = value.events.length;
      text = `Stripe webhook saved with ${eventCount} subscribed events.`;
    }
    if (state === 'succeeded' && stripeTool === 'setup_stripe_checkout') text = 'Prepared the hosted Checkout helper for preview and published sites.';
    if (state === 'succeeded' && stripeTool === 'stripe_api_read') {
      const rows = value.prices ?? value.products;
      if (Array.isArray(rows)) fields.push({ label: 'Results', value: `${rows.length}${value.truncated ? ' (limited)' : ''}` });
    }
    if (stripeTool === 'stripe_create_price') {
      if (typeof value.priceId === 'string' && /^price_[A-Za-z0-9]+$/.test(value.priceId)) fields.push({ label: 'Price ID', value: value.priceId });
    }
    if (state === 'succeeded' && stripeTool === 'stripe_implementation_planner' && Array.isArray(value.steps)) text = value.steps.join('\n');
    return readTimelineDetail({ kind: 'stripe', text, state, fields, presentation: stripeTool === 'stripe_create_product' ? 'product' : undefined });
  }
  if (name === 'call_gateway_connection') {
    const request = object(result.connectorRequest);
    if (request.kind === 'resend-approval') return { kind: 'note', text: 'Waiting for approval to send email with Resend.' };
    if (request.connector === 'resend') return { kind: 'note', text: 'Waiting for the user to connect Resend.' };
    if (result.connector === 'resend' && result.success === true) {
      if (Array.isArray(result.domains)) return { kind: 'note', text: 'Listed Resend sender domains (' + result.domains.length + ').' };
      return readTimelineDetail({ kind: 'resend-connected', text: 'Connected to ' + String(object(result.connection).name || 'Resend').slice(0, 80) });
    }
    if (request.kind === "link") return { kind: "note", text: "Waiting for the user to link a connector to this project." };
    const state = request.kind === 'reconnect' || request.kind === 'github-reconnect' ? 'reconnect'
      : result.status === 'awaiting_user' ? 'pending' : result.success === true ? 'succeeded' : 'failed';
    return readTimelineDetail({ ...object(result.timeline), state });
  }
    if (name === 'list_connections' && result.success === true) return { kind: 'note', text: `Found ${Array.isArray(result.connections) ? result.connections.length : 0} available connector connections.` };
  if (name === 'list_app_connectors' && result.success === true && Array.isArray(result.connectors)) {
      const names = { resend: 'Resend', stripe: 'Stripe', shopify: 'Shopify', github: 'GitHub API', google_search_console: 'Google Search Console', database: 'Bump AI Database', supabase: 'Supabase' };
    const statuses = { available: 'Available', connected: 'Connected', disabled: 'Disabled', reconnect: 'Reconnect needed', unavailable: 'Unavailable' };
      const rows = result.connectors.slice(0, Object.keys(names).length).flatMap(item => {
      const { id, status } = object(item);
      if (typeof id !== 'string' || typeof status !== 'string' || !Object.hasOwn(names, id) || !Object.hasOwn(statuses, status)) return [];
      return [`${names[id as keyof typeof names]} · ${statuses[status as keyof typeof statuses]}`];
    });
    if (rows.length) return { kind: 'note', text: rows.join('\n') };
  }
  if (name === 'get_project_traffic' && result.success === true) {
    const totals = object(result.totals);
    if (typeof totals.visits === 'number' && typeof totals.views === 'number') {
      return { kind: 'note', text: `${result.channel === 'search' ? 'SEO & AEO' : 'Published-site analytics'} · ${totals.visits} visits, ${totals.views} page views.` };
    }
  }
  if (name === 'get_connection_configuration' && result.success === true) {
    const connection = object(result.connection);
      if (connection.connector === 'resend') return { kind: 'note', text: 'Resend · ' + (connection.scope === 'emails:send' ? 'Sending access' : 'Full access') };
      if (connection.connector === 'github') return { kind: 'note', text: 'GitHub API\n\nApproval: ' + (connection.approval === 'allow' ? 'Always allow' : 'Ask each time') + '\n\nStatus: ' + String(connection.status || 'unknown') };
    const scopes = Array.isArray(connection.scopes) ? connection.scopes.filter(value => typeof value === 'string' && /^https:\/\/www\.googleapis\.com\/auth\/(?:webmasters(?:\.readonly)?|siteverification(?:\.verify_only)?)$/.test(value)) : [];
    return { kind: 'note', text: 'Google Search Console\n\nApproval: ' + (connection.approval === 'allow' ? 'Always allow' : 'Ask each time') + '\n\nGranted scopes:\n' + (scopes.length ? scopes.map(value => '- ' + value).join('\n') : 'No usable Google scopes.') };
  }
  if (result.success !== true) return;
  const tableEntries = object(result.schema).tables;
  const tables = Array.isArray(tableEntries)
    ? tableEntries.map(item => object(item).name).filter(safeIdentifier).slice(0, 12)
    : [];
  const names = tables.map(table => `\`${table}\``).join(', ');
  if (name === 'get_supabase_schema' || name === 'get_app_database_schema') {
    return { kind: 'note', text: names ? `Read managed table definitions: ${names}.` : 'No managed tables were returned.' };
  }
  if (name === 'setup_supabase_data') {
    const changes = Array.isArray(result.changes) ? result.changes.slice(0, 8).flatMap(item => {
      const { table, action, columns } = object(item);
      if (!safeIdentifier(table) || (action !== 'create' && action !== 'add_columns')) return [];
      const safeColumns = Array.isArray(columns) ? columns.filter(safeIdentifier).slice(0, 8).map(column => `\`${column}\``).join(', ') : '';
      return [action === 'create' ? `Created \`${table}\`${safeColumns ? ` with ${safeColumns}` : ''}.`
        : `Added columns to \`${table}\`${safeColumns ? ` (${safeColumns})` : ''}.`];
    }) : [];
    const source = names ? `Generated client and types for ${names}.` : 'Generated the project’s Supabase client and types.';
    const text = [...changes, source].join('\n\n');
    return { kind: 'note', text: text.length <= 1400 ? text : `${changes.length} schema changes. ${source}` };
  }
  if (name === 'setup_supabase_auth') {
    return { kind: 'note', text: 'Prepared the connected project’s Supabase Auth client and sign-in integration files.' };
  }
}
