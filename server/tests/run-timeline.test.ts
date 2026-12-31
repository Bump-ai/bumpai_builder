import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanTimeline, readTimelineDetail, timelineFile } from '../../src/lib/builder/run-timeline.js';
import { connectorTimelineResult, describeRunTool, publicShellCommand, publicSql } from '../services/runTimeline.js';
import { streamWithAdvancedLangGraph } from '../ai-engine/StreamHandler.js';
import { ChatHistoryManager } from '../chat-history.js';
import { normalizeHistory } from '../../src/lib/builder/wire-normalizer.js';
import { Session, type ChatMessage } from '../models.js';
import { waitingForStripe } from '../services/builderRunTitle.js';

test('Shopify product read-back retains images, saved SEO and unchanged variant information', () => {
  const result = { success: true, product: { id: 'gid://shopify/Product/1', title: 'Demo Zinc',
    descriptionHtml: 'Updated description', seo: { title: 'Demo Zinc', description: 'Store listing' },
    images: { nodes: [{ id: 'gid://shopify/ProductImage/2', url: 'https://cdn.shopify.com/test.png', altText: 'Test logo' }] },
    variants: { nodes: [{ id: 'gid://shopify/ProductVariant/3', price: '10.00', inventoryItem: { requiresShipping: true, tracked: false, measurement: { weight: { value: 0 } } } }] } } };
  const timeline = connectorTimelineResult('shopify_get_product', result, describeRunTool('shopify_get_product', { productId: result.product.id })?.detail);
  assert.equal(timeline?.kind, 'shopify');
  const text = JSON.stringify(timeline);
  for (const value of ['Updated description', 'Store listing', 'https://cdn.shopify.com/test.png', 'Test logo', '10.00', 'Requires shipping']) assert.ok(text.includes(value), value);
  assert.equal(describeRunTool('shopify_get_product', {})?.label, 'Fetched product');
  assert.equal(describeRunTool('shopify_add_product_images', {})?.label, 'Updated product');
});

test('historical runs remove blank thinking, internal chatter and duplicate progress', () => {
  const rows = ['Thinking · 2s', 'Working on the app', 'Tool executed: get_context', 'Tool executed: create_tasks',
    'Tool executed: prepare_project_images', 'Reading src/App.tsx', 'Read src/App.tsx', 'Running shell command', 'Ran npm run build'];
  assert.deepEqual(cleanTimeline(rows.map(label => ({ label, timestamp: '2026-11-05T12:00:00Z' }))).map(row => row.label),
    ['Understanding the project', 'Creating tasks', 'Read src/App.tsx', 'Ran command']);
  assert.deepEqual(timelineFile('Read src/App.tsx'), { verb: 'Read', path: 'src/App.tsx' });
});

test('Shopify image failures and saved alt text survive streaming and history', async () => {
  const chat = new ChatHistoryManager('shopify-image-fixture');
  chat.saveToDatabase = async () => {};
  const events: any[] = [];
  const input = { productId: 'gid://shopify/Product/1', images: [
    { url: 'https://example.com/one.png', alt: 'Requested alt' },
    { url: 'https://example.com/two.png' }, { url: 'https://example.com/three.png' },
  ] };
  const tool = 'shopify_add_product_images';
  const saved = { success: true, mediaId: 'gid://shopify/MediaImage/1', url: 'https://cdn.shopify.com/test.png', alt: 'Saved alt' };
  const approvedDetail = describeRunTool(tool, input)?.detail;
  const agent = { async *streamEnhancedResponse() {
    yield { type: 'tool_response', tool_name: tool, tool_call_id: 'invalid',
      content: 'Tool execution failed: Received tool input did not match expected schema: raw private details' };
    yield { type: 'tool_response', tool_name: 'resume_approved_action', tool_call_id: 'partial', content: JSON.stringify({
      approvedAction: tool, approvedDetail, result: { success: false, error: 'Shopify file permission is missing.',
        results: [saved, { success: false }] },
    }) };
    yield { type: 'tool_response', tool_name: 'resume_approved_action', tool_call_id: 'saved', content: JSON.stringify({
      approvedAction: tool, approvedDetail, result: { success: true, results: [saved] },
    }) };
  } };
  await streamWithAdvancedLangGraph(agent as any, chat, 'Attach product images', '', event => events.push(event), 'image-run', {} as any);
  const timeline = events.filter(event => event.type === 'run_activity');
  assert.deepEqual(timeline.map(event => [event.label, event.status]), [
    ['Shopify image update failed', 'failed'], ['Shopify image update failed', 'failed'], ['Updated product', 'completed'],
  ]);
  assert.match(timeline[0].detail.text, /invalid fields/);
  assert.match(timeline[1].detail.text, /file permission is missing.*1 of 3 images saved/);
  for (const entry of timeline.slice(1)) {
    const savedFields = entry.detail.fields.find((field: { label: string }) => field.label === 'Saved Shopify images').groups[0];
    assert.equal(savedFields.find((field: { label: string }) => field.label === 'Alt text').value, 'Saved alt');
  }
  assert.doesNotMatch(JSON.stringify(timeline), /raw private details/);
  assert.deepEqual(chat.getHistory().map(row => row.timelineDetail), timeline.map(event => event.detail));

  const [historical] = cleanTimeline([{ label: 'Updated product', timestamp: '2026-11-05T12:00:00Z', status: 'failed', detail: approvedDetail }]);
  assert.equal(historical.label, 'Shopify product update failed');
  assert.match(historical.detail?.text ?? '', /did not record a failure reason/);
});

test('Shopify timeline keeps the branded setup result and nested batch fields across approval resume', async () => {
  const chat = new ChatHistoryManager('shopify-fixture');
  chat.saveToDatabase = async () => {};
  const events: any[] = [];
  const id = 'b'.repeat(24);
  const input = { products: [
    { title: 'Lavender Candle', variants: [{ price: '12.00', requiresShipping: true }] },
    { title: 'Cedar Candle', variants: [{ price: '15.00', sku: 'CEDAR-01' }] },
  ] };
  const approval = { id, kind: 'agent-approval', connectionId: id, tool: 'shopify_create_products', name: 'Create product', description: 'Create products.' };
  const agent = { async *streamEnhancedResponse() {
    const response = (name: string, result: unknown) => ({
      type: 'tool_response', tool_name: name, tool_call_id: name, content: JSON.stringify(result),
    });
    yield response('shopify_connection_status', { success: true, newStore: true, domain: 'fixture.myshopify.com' });
    yield response('shopify_create_products', { success: false, status: 'awaiting_user', connectorRequest: approval });
    yield response('resume_approved_action', { approvedAction: 'shopify_create_products',
      approvedDetail: describeRunTool('shopify_create_products', input)?.detail, result: { success: true } });
    yield response('shopify_get_shop_domain', { success: true, domain: 'fixture.myshopify.com' });
    yield response('shopify_get_storefront_token', { success: true, accessToken: 'shpat_fixtureSecret' });
  } };
  await streamWithAdvancedLangGraph(agent as any, chat, 'Set up Shopify', '', event => events.push(event), 'shopify-run', {} as any);
  const timeline = events.filter(event => event.type === 'run_activity');
  assert.deepEqual(timeline.map(event => event.label), [
    'Created Shopify store', 'Waiting for approval', 'Created products', 'Fetched shop domain', 'Fetched storefront token',
  ]);
  assert.equal(timeline[0].detail.presentation, 'connected');
  assert.equal(events.find(event => event.type === 'connector_request').connectorRequest.tool, 'shopify_create_products');
  assert.equal(timeline[2].detail.count, 2);
  const batch = timeline[2].detail.fields.find((field: { label: string }) => field.label === 'Products');
  assert.equal(batch.groups[1].find((field: { label: string }) => field.label === 'Title').value, 'Cedar Candle');
  const variants = batch.groups[0].find((field: { label: string }) => field.label === 'Variants');
  assert.equal(variants.groups[0].find((field: { label: string }) => field.label === 'Requires shipping').value, 'Yes');
  assert.doesNotMatch(JSON.stringify(timeline), /shpat_fixtureSecret/);
  const saved = new Session({ project: id, projectMetadataId: id, chatHistory: chat.getHistory() });
  await saved.validate();
  assert.deepEqual(readTimelineDetail(saved.chatHistory.find((row: ChatMessage) => row.content === 'Created products')?.timelineDetail), timeline[2].detail);
});

test('resume restores only the active run’s timeline and keeps its IDs and disclosures', () => {
  const chat = new ChatHistoryManager('session');
  chat.addMessage('status', 'Read older.ts', { requestId: 'older', stepId: 'run-tool-older', isToolCall: true });
  chat.addMessage('human', 'Update the notebook', { requestId: 'current' });
  chat.addMessage('status', 'Tool executed: internal_tool', { requestId: 'current', stepId: 'internal-tool', isToolCall: true });
  chat.addMessage('status', 'Agent update', { requestId: 'current', stepId: 'run-progress-note', isToolCall: true,
    timelineDetail: { kind: 'note', text: 'I’ll inspect the notebook routes.' } });
  chat.addMessage('status', 'Ran command', { requestId: 'current', stepId: 'run-tool-build', isToolCall: true, status: 'failed',
    timelineDetail: { kind: 'command', text: 'npm run build' } });
  const messages = normalizeHistory(JSON.parse(JSON.stringify(chat.toReactFormat('current'))));
  const activities = messages.filter(message => message.activity);
  assert.deepEqual(activities.map(message => message.id), ['run-progress-note', 'run-tool-build']);
  assert.equal(activities[0].activity?.label, 'I’ll inspect the notebook routes.');
  assert.equal(activities[0].activity?.timelineLabel, 'Agent update');
  assert.equal(activities[1].activity?.status, 'failed');
  assert.deepEqual(activities[1].activity?.timelineDetail, { kind: 'command', text: 'npm run build' });
  assert.equal(activities[1].timestamp, chat.getHistory().at(-1)?.timestamp.toISOString());
  assert.equal(normalizeHistory(chat.toReactFormat()).some(message => message.activity), false);
});

test('command disclosures retain diagnostics and inline scripts while redacting credential values', () => {
  assert.deepEqual(describeRunTool('run_shell_command', { command: 'npm run build' }),
    { label: 'Ran command', detail: { kind: 'command', text: 'npm run build' } });
  assert.equal(publicShellCommand('cat src/App.tsx'), 'cat src/App.tsx');
  for (const unsafe of ['echo super-secret', 'cat src/.env.production']) {
    const display = publicShellCommand(unsafe);
    assert.ok(display?.includes('[arguments hidden]'));
    assert.ok(!display?.includes('secret'));
    assert.ok(!display?.includes('user:'));
  }
  assert.equal(publicShellCommand('node -e "console.log(process.env.PRIVATE_TOKEN)"'), 'node -e "console.log(process.env.PRIVATE_TOKEN)"');
  assert.equal(publicShellCommand('API_KEY=secret node script.js'), '[environment value hidden] node script.js');
  assert.ok(!publicShellCommand('curl https://' + 'user:secret@example.com')?.includes('user:secret'));
  assert.equal(publicShellCommand('npm run build && node scripts/check-preview.js'), 'npm run build && node scripts/check-preview.js');
  for (const command of ['curl -H ' + '"Authorization: Bearer privatevalue" https://example.com',
    'curl ' + '-u username:privatevalue https://example.com', 'node -e "const apiKey = \'privatevalue\'"']) {
    assert.ok(!publicShellCommand(command)?.includes('privatevalue'));
  }
});

test('SQL disclosures never expose bind values, inline data or comments', () => {
  assert.deepEqual(describeRunTool('query_app_database', {
    sql: 'SELECT title FROM app.notes WHERE title = $1 AND body = \'private\' -- secret',
    parameters: ['personal value'],
  }), { label: 'Queried database', detail: { kind: 'sql', text: 'SELECT title FROM app.notes WHERE title = $1 AND body = ?' } });
  assert.equal(publicSql("UPDATE notes SET body = $$private value$$ WHERE id = 741"), 'UPDATE notes SET body = ? WHERE id = ?');
  assert.equal(publicSql("SELECT E'escaped\\'private'"), undefined);
});

test('Supabase tool outcomes are streamed and saved with safe timeline detail', async () => {
  const history: Array<{ label: string; metadata: any }> = [];
  const events: any[] = [];
  const agent = { async *streamEnhancedResponse() {
    yield { type: 'tool_response', tool_name: 'get_supabase_schema', tool_call_id: 'read',
      content: JSON.stringify({ success: true, schema: { tables: [{ name: 'notes', rows: ['private customer value'] }] } }) };
    yield { type: 'tool_response', tool_name: 'setup_supabase_auth', tool_call_id: 'auth',
      content: 'Tool execution failed: raw provider details' };
  } };
  const chat = {
    toGeminiFormat: () => [],
    addMessage: (_role: string, label: string, metadata: any) => history.push({ label, metadata }),
    saveToDatabase: async () => {},
  };
  await streamWithAdvancedLangGraph(agent as any, chat as any, 'Use Supabase', '', event => events.push(event), 'fixture', {} as any);
  assert.deepEqual(events.map(({ type, label, status }) => [type, label, status]), [
    ['run_activity', 'Inspected Supabase schema', 'completed'],
    ['run_activity', 'Set up Supabase sign-in', 'failed'],
  ]);
  assert.deepEqual(history[0].metadata.timelineDetail, events[0].detail);
  assert.match(events[0].detail.text, /notes/);
  assert.doesNotMatch(JSON.stringify({ history, events }), /private customer value|raw provider details/);
});

test('Stripe approvals and resumed calls retain operation details and a permanently visible product result', async () => {
  const chat = new ChatHistoryManager('stripe-fixture');
  chat.saveToDatabase = async () => {};
  const events: any[] = [];
  const id = 'a'.repeat(24);
  const approval = { id, kind: 'agent-approval', connectionId: id, name: 'Get stripe account info', description: 'Check the connected account.' };
  const instructions = { operationId: 'GetPrices', parameters: { limit: 100, active: true, currency: 'eur', type: 'one_time', expand: ['data.product'] } };
  const product = { product: { name: 'Demo Digital Download', description: 'A download for test purchases.', price: { amount: 500, currency: 'eur' } } };
  const agent = { async *streamEnhancedResponse() {
    yield { type: 'tool_response', tool_name: 'stripe_get_account_info', tool_call_id: 'ask',
      content: JSON.stringify({ success: false, status: 'awaiting_user', connectorRequest: approval }) };
    for (const [tool, input, result] of [
      ['stripe_get_account_info', { mode: 'test' }, { success: true, accountId: 'acct_example', chargesEnabled: true }],
      ['stripe_api_search', { intent: 'list', resource: 'products and prices', limit: 2 }, { success: true }],
      ['stripe_api_details', { operationId: 'GetPrices' }, { success: true }],
      ['stripe_api_read', instructions, { success: true, prices: [{ private: 'not in activity' }] }],
      ['stripe_create_product', product, { success: true, priceId: 'price_example' }],
    ] as const) {
      yield { type: 'tool_response', tool_name: 'resume_approved_action', tool_call_id: tool,
        content: JSON.stringify({ approvedAction: tool, approvedDetail: describeRunTool(tool, input)?.detail, result }) };
    }
    yield { type: 'tool_response', tool_name: 'stripe_get_account_info', tool_call_id: 'duplicate',
      content: JSON.stringify({ success: true, reused: true, accountId: 'acct_example', chargesEnabled: true }) };
  } };
  await streamWithAdvancedLangGraph(agent as any, chat, 'Set up Stripe', '', event => events.push(event), 'stripe-request', {} as any);
  const history = chat.getHistory();
  assert.equal(waitingForStripe(history, 'stripe-request'), true);
  assert.equal(waitingForStripe(history, 'other-request'), false);
  const timeline = events.filter(event => event.type === 'run_activity');
  assert.deepEqual(timeline.map(event => event.label), ['Get stripe account info', 'Get stripe account info', 'Stripe api search', 'Stripe api details', 'Stripe api read', 'Created Stripe product and price']);
  assert.equal(timeline[0].detail.state, 'pending');
  assert.equal(timeline[4].detail.fields.find((field: { label: string }) => field.label === 'Expand').value, 'data.product');
  assert.equal(timeline[5].detail.presentation, 'product');
  assert.deepEqual(timeline[5].detail.fields.map((field: { label: string }) => field.label), ['Name', 'Description', 'Price']);
  assert.doesNotMatch(JSON.stringify(timeline), /not in activity/);
  const saved = new Session({ chatHistory: history });
  assert.deepEqual(readTimelineDetail(saved.chatHistory.at(-1)?.timelineDetail), timeline[5].detail);
  assert.doesNotMatch(JSON.stringify(readTimelineDetail({ kind: 'stripe', text: 'rk_test_example', fields: [{ label: 'Secret', value: 'hidden-data' }] })), /rk_test_example|hidden-data/);
});
