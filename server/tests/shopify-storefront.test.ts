import assert from 'node:assert/strict';
import test from 'node:test';
import { shopifyBrowserSource } from '../services/shopify/storefront.js';

test('storefront reports billing, revoked access and throttling instead of empty catalog', async t => {
  const savedFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = savedFetch; });
  const source = shopifyBrowserSource('fixture.myshopify.com', 'public-fixture');
  const helper = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  for (const [status, message] of [[402, /billing/], [401, /reconnect/], [403, /reconnect/], [429, /too many requests/]] as const) {
    globalThis.fetch = async () => new Response(null, { status });
    await assert.rejects(helper.listProducts(), message);
  }
  for (const status of [400, 200]) {
    globalThis.fetch = async () => Response.json({ errors: [{ message: 'Online Store channel is locked.' }] }, { status });
    await assert.rejects(helper.listProducts(), /choose a paid plan.*unlock selling/i);
    await assert.rejects(helper.createCart([]), /choose a paid plan.*unlock selling/i);
  }
  globalThis.fetch = async () => Response.json({ errors: [{ message: 'Invalid request.' }] }, { status: 400 });
  await assert.rejects(helper.listProducts(), /rejected the storefront request/i);
  const requests: any[] = [];
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ data: { cartCreate: { cart: { checkoutUrl: 'https://fixture.myshopify.com/checkouts/qa', totalQuantity: 2 }, userErrors: [] } } });
  };
  const cart = await helper.createCart([{ merchandiseId: 'gid://shopify/ProductVariant/1', quantity: 2 }]);
  assert.equal(helper.checkoutLink(cart), 'https://fixture.myshopify.com/checkouts/qa');
  assert.deepEqual(requests[0].variables.input.lines, [{ merchandiseId: 'gid://shopify/ProductVariant/1', quantity: 2 }]);
  assert.match(helper.formatPrice({ amount: '1200.00', currencyCode: 'PKR' }, 'en-US'), /PKR/);
  assert.throws(() => helper.checkoutLink({checkoutUrl:'javascript:alert(1)'}));
});
