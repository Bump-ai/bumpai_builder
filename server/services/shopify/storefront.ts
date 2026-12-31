import { shopifyDomain } from '../../../src/lib/builder/shopify.js';
import { shopifyFail, shopifyVersion } from './connection.js';

export const shopifyOnlineStoreLockedError = 'Online Store channel is locked.';

function storefrontEndpoint(domain: string) {
  if (!shopifyDomain.test(domain)) throw shopifyFail('Shopify storefront access is unavailable.', 422);
  return 'https://' + domain + '/api/' + shopifyVersion + '/graphql.json';
}

export async function checkShopifyOnlineStoreLock(domain: string, token?: string | null): Promise<boolean | null> {
  if (!token) return null;
  try {
    const response = await fetch(storefrontEndpoint(domain), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Storefront-Access-Token': token },
      body: JSON.stringify({ query: 'query CheckOnlineStore { products(first: 1) { nodes { id } } }' }),
    });
    if (!response.ok && response.status !== 400) return null;
    const result = await response.json();
    if (Array.isArray(result?.errors) && result.errors.some((error: { message?: string } | null) =>
      error?.message === shopifyOnlineStoreLockedError)) return true;
    return response.ok && !result?.errors?.length && Array.isArray(result?.data?.products?.nodes) ? false : null;
  } catch {
    return null;
  }
}

export function shopifyBrowserSource(domain: string, storefrontToken: string) {
  if (!storefrontToken) throw shopifyFail('Shopify storefront access is unavailable.', 422);
  return `// Public Shopify Storefront credentials. Admin authorization remains on the Bump server.
const endpoint = ${JSON.stringify(storefrontEndpoint(domain))};
const headers = {'Content-Type': 'application/json', 'X-Shopify-Storefront-Access-Token': ${JSON.stringify(storefrontToken)}};

async function request(query, variables) {
  const response = await fetch(endpoint, {method: 'POST', headers, body: JSON.stringify({query, variables})});
  if (response.status === 400 || response.ok) {
    const result = await response.json().catch(() => null);
    if (Array.isArray(result?.errors) && result.errors.some(error => error?.message === ${JSON.stringify(shopifyOnlineStoreLockedError)})) {
      throw new Error('Selling is locked on Shopify. If the store is on a trial, choose a paid plan in Shopify Admin under Settings → Plan to unlock selling. If you already have a paid plan, check your Online Store channel in Shopify Admin.');
    }
    if (response.status === 400) throw new Error('Shopify rejected the storefront request.');
    if (result?.errors?.length || !result?.data) throw new Error('Shopify could not load the storefront.');
    return result.data;
  }
  if (response.status === 402) throw new Error('Shopify requires store billing setup before this request can continue. Contact the store owner.');
  if (response.status === 401 || response.status === 403) throw new Error('Shopify storefront access is unavailable. The store owner needs to reconnect Shopify.');
  if (response.status === 429) throw new Error('Shopify is receiving too many requests. Please try again shortly.');
  throw new Error('Shopify storefront is unavailable. Please try again.');
}

const variantFields = 'id title availableForSale selectedOptions { name value } image { url altText } price { amount currencyCode } compareAtPrice { amount currencyCode }';
const productFields = 'id handle title description descriptionHtml availableForSale vendor productType tags seo { title description } featuredImage { url altText } images(first: 20) { nodes { url altText } } options { name values } variants(first: 50) { nodes { ' + variantFields + ' } pageInfo { hasNextPage endCursor } }';
const cartFields = 'id checkoutUrl totalQuantity discountCodes { code applicable } cost { totalAmount { amount currencyCode } } lines(first: 50) { nodes { id quantity merchandise { ... on ProductVariant { id title product { title } price { amount currencyCode } } } } }';

export async function listProducts(first = 24, after = null) {
  return (await request('query Products($first:Int!,$after:String){products(first:$first,after:$after){nodes{' + productFields + '}pageInfo{hasNextPage endCursor}}}', {first, after})).products;
}
export function formatPrice(price, locale) {
  return new Intl.NumberFormat(locale, {style: 'currency', currency: price.currencyCode}).format(Number(price.amount));
}
export async function productByHandle(handle) {
  return (await request('query Product($handle:String!){product(handle:$handle){' + productFields + '}}', {handle})).product;
}
export async function productVariants(id, first = 50, after = null) {
  return (await request('query Variants($id:ID!,$first:Int!,$after:String){product(id:$id){variants(first:$first,after:$after){nodes{' + variantFields + '}pageInfo{hasNextPage endCursor}}}}', {id, first, after})).product?.variants;
}
export async function listCollections(first = 24, after = null) {
  return (await request('query Collections($first:Int!,$after:String){collections(first:$first,after:$after){nodes{id handle title description image{url altText}}pageInfo{hasNextPage endCursor}}}', {first, after})).collections;
}
export async function collectionByHandle(handle, first = 24, after = null) {
  return (await request('query Collection($handle:String!,$first:Int!,$after:String){collection(handle:$handle){id handle title description image{url altText} products(first:$first,after:$after){nodes{' + productFields + '}pageInfo{hasNextPage endCursor}}}}', {handle, first, after})).collection;
}
export async function readCart(id) {
  return (await request('query Cart($id:ID!){cart(id:$id){' + cartFields + '}}', {id})).cart;
}
async function change(operation, definition, args, variables) {
  const data = await request('mutation(' + definition + '){' + operation + '(' + args + '){cart{' + cartFields + '} userErrors{message}}}', variables);
  const result = data[operation];
  if (result.userErrors?.length || !result.cart) throw new Error(result.userErrors?.[0]?.message || 'Shopify could not update the cart.');
  return result.cart;
}
export function createCart(lines) {
  return change('cartCreate', '$input:CartInput!', 'input:$input', {input:{lines}});
}
export function addCartLines(cartId, lines) {
  return change('cartLinesAdd', '$cartId:ID!,$lines:[CartLineInput!]!', 'cartId:$cartId,lines:$lines', {cartId,lines});
}
export function updateCartLines(cartId, lines) {
  return change('cartLinesUpdate', '$cartId:ID!,$lines:[CartLineUpdateInput!]!', 'cartId:$cartId,lines:$lines', {cartId,lines});
}
export function removeCartLines(cartId, lineIds) {
  return change('cartLinesRemove', '$cartId:ID!,$lineIds:[ID!]!', 'cartId:$cartId,lineIds:$lineIds', {cartId,lineIds});
}
export function updateCartDiscountCodes(cartId, discountCodes) {
  return change('cartDiscountCodesUpdate', '$cartId:ID!,$discountCodes:[String!]!', 'cartId:$cartId,discountCodes:$discountCodes', {cartId,discountCodes});
}
export function checkoutLink(cart) {
  const url = new URL(cart.checkoutUrl);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid Shopify checkout link.');
  return url.href;
}
`;
}
