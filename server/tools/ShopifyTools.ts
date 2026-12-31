import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { databaseActor } from '../services/app-database/service.js';
import { requestConnectorLink } from '../services/connectorLinkRequests.js';
import { ConnectorLinkRequestModel } from '../models/ConnectorLinkRequest.mongoose.js';
import { readAgentPermissions } from '../services/agentPermissions.js';
import { ProjectShopify, ProjectShopifyGrant } from '../models/ProjectShopify.mongoose.js';
import { requireShopify, shopifyError, shopifyFail, shopifySession, shopifyState } from '../services/shopify/connection.js';
import { shopifyBrowserSource } from '../services/shopify/storefront.js';
import { readShopifyReadiness } from '../services/shopify/readiness.js';
import { addShopifyProductImages, shopifyImagesInput } from '../services/shopify/images.js';
import { isShopifyTool, type ShopifyToolName } from '../../src/lib/builder/shopify.js';

const name = z.string().trim().min(1).max(200);
const money = z.string().regex(/^\d{1,10}(?:\.\d{1,3})?$/);
const gid = (type: string) => z.string().regex(new RegExp('^gid://shopify/' + type + '/[0-9]+$'));
const productId = gid('Product'), variantId = gid('ProductVariant');
const discountId = gid('DiscountCodeNode'), ruleId = gid('DiscountAutomaticNode');
const optionNames = ['option1', 'option2', 'option3'] as const;
const options = z.array(z.strictObject({ name, values: z.array(name).min(1).max(100) })).max(3);
const seo = z.strictObject({ title: z.string().max(70).optional(), description: z.string().max(320).optional() });
const variant = z.strictObject({
  price: money.optional(), compareAtPrice: money.nullable().optional(), sku: name.optional(), barcode: name.optional(),
  option1: name.optional(), option2: name.optional(), option3: name.optional(),
  weight: z.number().min(0).max(100000).optional(), requiresShipping: z.boolean().optional(), tracked: z.boolean().optional(),
  inventoryPolicy: z.enum(['DENY', 'CONTINUE']).optional(),
});
const product = z.strictObject({
  title: name, descriptionHtml: z.string().max(8000).optional(), vendor: name.optional(), productType: name.optional(),
  tags: z.array(name).max(40).optional(), options: options.optional(),
  images: z.array(z.url().refine(url => url.startsWith('https://'))).max(10).optional(),
  status: z.enum(['ACTIVE', 'DRAFT', 'ARCHIVED']).optional(),
  seo: seo.optional(),
});
const addedVariant = variant.extend({ price: money, option1: name });
const variantEdit = z.strictObject({ variantId, variant });
const variantTarget = z.strictObject({ productId });
const uniqueIds = <T>(items: T[], id: (item: T) => string) => new Set(items.map(id)).size === items.length;
const creation = product.extend({ publishToStorefront: z.boolean().optional(), variants: z.array(variant.extend({ price: money })).min(1).max(50) }).superRefine((item, ctx) => {
  if (item.publishToStorefront && item.status && item.status !== 'ACTIVE') ctx.addIssue({ code: 'custom', message: 'Only active products can be made available.' });
  if (!item.options?.length && item.variants.length > 1) ctx.addIssue({ code: 'custom', message: 'Multiple variants require product options.' });
  for (const [index, row] of item.variants.entries()) {
    if (optionNames.some((key, n) => item.options?.[n] ? !item.options[n].values.includes(row[key] ?? '') : Boolean(row[key])))
      ctx.addIssue({ code: 'custom', path: ['variants', index], message: 'Select a value for every configured product option.' });
  }
});
const discount = z.strictObject({
  title: name, percentage: z.number().gt(0).max(100).optional(), amount: money.optional(),
  startsAt: z.iso.datetime().optional(), endsAt: z.iso.datetime().nullable().optional(), usageLimit: z.number().int().positive().optional(),
  productIds: z.array(productId).min(1).max(50).optional(),
  variantIds: z.array(variantId).min(1).max(50).optional(),
}).refine(value => (value.percentage === undefined) !== (value.amount === undefined), 'Use one discount amount or percentage.');
const codeDiscount = discount.safeExtend({ code: z.string().trim().min(1).max(100) });
const discountChanges = z.strictObject({
  title: name.optional(), percentage: z.number().gt(0).max(100).optional(), amount: money.optional(),
  startsAt: z.iso.datetime().optional(), endsAt: z.iso.datetime().nullable().optional(),
});
const discountUpdate = discountChanges.refine(value => value.percentage === undefined || value.amount === undefined, 'Use one discount amount or percentage.');
const empty = z.strictObject({});
const specs = {
  shopify_get_product: { schema: z.strictObject({ productId }), description: 'Fetch one real Shopify product by ID, including its current details, SEO, variant IDs and Shopify-hosted images. Use before editing and to verify the saved result afterward. Never invent product IDs.' },
  shopify_search_products: { schema: z.strictObject({ query: z.string().trim().min(1).max(500), first: z.number().int().min(1).max(25).default(15), after: z.string().max(600).optional() }), description: 'Search real Shopify products by title, handle, SKU or tags using Shopify product search syntax. Return matching IDs before fetching and updating a specific product.' },
  shopify_list_collections: { schema: z.strictObject({ first: z.number().int().min(1).max(25).default(15), after: z.string().max(600).optional() }), description: 'List actual Shopify collections with product membership and IDs. These are stored in Shopify, separate from category filters coded in the storefront.' },
  shopify_create_collections: { schema: z.strictObject({ collections: z.array(z.strictObject({ title: name, handle: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100), descriptionHtml: z.string().max(8000).optional(), productIds: z.array(productId).max(50), seo: seo.optional(), publishToStorefront: z.boolean().default(false) })).min(1).max(20).refine(items => new Set(items.map(item => item.handle)).size === items.length, 'Use unique collection handles.') }), description: 'Create real manual Shopify collections and add existing product IDs. Handles must be unique. Retrying a handle reuses the existing manual collection and adds missing products without removing its other members. Use the same handles when resuming partial failures. Set publishToStorefront when the user wants these collections available to storefront queries. This does not publish the Bump app.' },
  shopify_add_product_images: { schema: shopifyImagesInput, description: 'Append images to a real Shopify product while preserving its existing gallery. Supply generated assetId, the exact chat attachment filename, a project filePath under public/, src/assets/, qa-media/ or .bumpai/attachments/, or an anonymous HTTPS image URL. Use generate_image first for AI imagery. Reuse identical inputs on retry. Bump reads the image bytes and uploads a copy into Shopify; placing an image in website code alone does not update Shopify. This works before the Bump app is published. Afterward fetch the product and display its live Shopify image gallery.' },
  shopify_check_readiness: { schema: empty, description: 'Read Shopify plan and outstanding setup steps. Use for checkout not accepting orders. This cannot verify payment-provider activation, shipping eligibility or successful checkout. Explain the returned guidance; never select a paid plan automatically.' },
  enable_shopify: { schema: z.strictObject({ setup: z.enum(['new', 'existing']).default('existing') }), description: 'Request Shopify enablement. If setup is unclear, ask the user to choose Create a new store or Connect existing store first. Shopify creates and authorizes stores. Use the secure connection card for any app credentials.' },
  shopify_connect_store: { schema: empty, description: 'Open the secure Shopify connection card for an existing store or to reconnect a collaborator. When explaining setup, direct the user to click Allow, choose a saved store or use Add store app if offered, then authorize in Shopify. The custom app guide is at /docs/connect-shopify. Never ask the user to paste a Shopify secret into chat. Wait for authorization before continuing.' },
  shopify_connection_status: { schema: z.strictObject({ id: z.string().regex(/^[a-f0-9]{24}$/).optional() }), description: 'Verify Shopify connection status. Builder supplies the connection ID when it resumes a verified authorization.' },
  shopify_claim_store: { schema: empty, description: 'Get the connected store’s Shopify Admin link for ownership and plans. Shopify handles ownership and billing.' },
  shopify_list_products: { schema: z.strictObject({ first: z.number().int().min(1).max(25).default(15), after: z.string().max(600).optional() }), description: 'List products and variant IDs from the connected Shopify store. Paginate with endCursor.' },
  shopify_list_discounts: { schema: z.strictObject({ first: z.number().int().min(1).max(25).default(15), after: z.string().max(600).optional() }), description: 'List existing code and automatic discounts with their Shopify IDs. Paginate with endCursor.' },
  shopify_create_products: { schema: z.strictObject({ products: z.array(creation).min(1).max(20).refine(items => new Set(items.map(item => JSON.stringify(item))).size === items.length, 'Remove duplicate products from the batch.'), requestId: z.uuid() }), description: 'Create up to 20 Shopify products in order. Provide a fresh requestId for new work and reuse it with identical inputs for each unfinished product when resuming. Use DRAFT when requested. Set publishToStorefront only when the user wants the product available to buy from the connected storefront; this is separate from publishing the Bump project.' },
  shopify_update_products: { schema: z.strictObject({ products: z.array(product.partial().extend({ productId })).min(1).max(20).refine(items => uniqueIds(items, item => item.productId), 'Duplicate product IDs are not allowed.') }), description: 'Update real Shopify product titles, descriptions, vendor, product type, tags, options, status or SEO. Fetch current details first. Supply only intended fields. Options, tags and images are full lists if supplied. To append images while preserving the gallery use shopify_add_product_images. Use the variant tools for prices, SKU, barcode and other variant changes. Fetch the product afterward to verify what Shopify saved.' },
  shopify_delete_products: { schema: z.strictObject({ productIds: z.array(productId).min(1).max(50).refine(items => uniqueIds(items, item => item), 'Duplicate product IDs are not allowed.') }), description: 'Permanently remove up to 50 products by ID. Use only at the user’s request.' },
  shopify_add_variant: { schema: variantTarget.extend({ variants: z.array(addedVariant).min(1).max(20) }), description: 'Add one to 20 variants to a product. Supply values for its product options.' },
  shopify_update_variant: { schema: variantTarget.extend({ variants: z.array(variantEdit).min(1).max(20).refine(items => uniqueIds(items, item => item.variantId), 'Duplicate variant IDs are not allowed.') }), description: 'Update one to 20 variants on a product. Include only the fields the user wants changed.' },
  shopify_delete_variant: { schema: variantTarget.extend({ variantIds: z.array(variantId).min(1).max(50).refine(items => uniqueIds(items, item => item), 'Duplicate variant IDs are not allowed.') }), description: 'Permanently remove one to 50 Shopify variants on a product at the user’s request.' },
  shopify_create_discount: { schema: z.strictObject({ discount: codeDiscount }), description: 'Create a fixed-amount or percentage discount code. Supply productIds or variantIds to limit eligibility; omitting both applies to all products. Amount is in the store currency.' },
  shopify_update_discount: { schema: z.strictObject({ id: discountId, discount: discountUpdate.safeExtend({ code: name.optional(), usageLimit: z.number().int().positive().nullable().optional() }) }), description: 'Update only the specified properties of an existing basic Shopify discount code.' },
  shopify_delete_discount: { schema: z.strictObject({ id: discountId }), description: 'Permanently delete a discount code by ID.' },
  shopify_create_price_rule: { schema: z.strictObject({ discount }), description: 'Create an automatic Shopify discount, the GraphQL equivalent of a code-free price rule.' },
  shopify_update_price_rule: { schema: z.strictObject({ id: ruleId, discount: discountUpdate }), description: 'Update only the specified properties of an existing basic automatic Shopify discount.' },
  shopify_delete_price_rule: { schema: z.strictObject({ id: ruleId }), description: 'Permanently delete an automatic Shopify discount.' },
  shopify_get_shop_domain: { schema: empty, description: 'Get the connected Shopify domain.' },
  shopify_get_storefront_token: { schema: empty, description: 'Prepare public Storefront API access. Admin credentials never leave Bump. Call before shopify_setup_storefront.' },
  shopify_setup_storefront: { schema: empty, description: 'Return browser source for Shopify products, variants, cart and hosted checkout. Save it in the app and wire it to preview.' },
} satisfies Record<ShopifyToolName, { schema: z.ZodType; description: string }>;

export const shopifyToolNames = Object.keys(specs) as ShopifyToolName[];
export function shopifyToolInput(tool: string, raw: unknown): Record<string, unknown> {
  if (!isShopifyTool(tool)) throw shopifyFail('Unknown Shopify action.');
  return specs[tool].schema.parse(raw) as Record<string, unknown>;
}
type Admin = NonNullable<Awaited<ReturnType<typeof shopifySession>>>['admin'];
type Mutation = { userErrors?: { field?: string[]; code?: string }[] } & Record<string, unknown>;
type CatalogResult = {
  success: boolean; reconnect?: boolean; failedIndex?: number;
  error?: string; instructions?: string;
  results?: { index: number; success: boolean; result?: unknown; error?: string }[];
  [key: string]: unknown;
};
async function mutate(admin: Admin, operation: string, definitions: string, args: string, selection: string, variables: Record<string, unknown>) {
  const data = await admin<Record<string, Mutation>>(
    'mutation ' + operation + '(' + definitions + '){' + operation + '(' + args + '){' + selection + ' userErrors{field message}}}',
    variables,
  );
  const result = data[operation];
  if (!result || result.userErrors?.length) {
    const fields = result?.userErrors?.flatMap(error => error.field ?? []).filter(field => /^[a-zA-Z0-9_]+$/.test(field)).slice(0, 6);
    throw shopifyFail('Shopify rejected this change.' + (fields?.length ? ' Review: ' + fields.join(', ') + '.' : ''), 422);
  }
  const { userErrors: _errors, ...output } = result;
  return output;
}
async function batch<T>(items: T[], run: (value: T, index: number, recordPartial: (result: unknown) => void) => Promise<unknown>): Promise<CatalogResult & { results: NonNullable<CatalogResult['results']> }> {
  const results: NonNullable<CatalogResult['results']> = [];
  for (const [index, item] of items.entries()) {
    let partial: unknown;
    try { results.push({ index, success: true, result: await run(item, index, result => { partial = result; }) }); }
    catch (error) {
      const failure = shopifyError(error);
      results.push({ index, success: false, error: failure.message, ...(partial === undefined ? {} : { result: partial }) });
      if ([401, 403, 429, 502, 503].includes(failure.statusCode)) return { success: false, results, failedIndex: index, error: failure.message, reconnect: failure.statusCode === 401,
        ...(failure.statusCode === 403 ? { status: 'blocked', code: 'SHOPIFY_PERMISSION_DENIED', instructions: 'Stop. Ask the store owner to restore the missing Shopify permissions. Do not retry successful items or bypass the denial.' } : {}) };
    }
  }
  const failures = results.filter(result => !result.success).length;
  return { success: !failures, results, ...(failures ? { error: failures + ' Shopify catalog changes failed.' } : {}) };
}
type Product = z.infer<typeof product>;
function productInput({ images, options, ...fields }: Partial<Product>) {
  return { ...fields,
    ...(options === undefined ? {} : { productOptions: options.map(option => ({ name: option.name, values: option.values.map(value => ({ name: value })) })) }),
    ...(images === undefined ? {} : { files: images.map(originalSource => ({ originalSource, contentType: 'IMAGE' })) }),
  };
}
function variantInput(input: z.infer<typeof variant>, names: string[]) {
  const { option1, option2, option3, sku, weight, tracked, requiresShipping, ...values } = input;
  const optionValues = [option1, option2, option3].flatMap((value, index) => {
    if (value === undefined) return [];
    if (!names[index]) throw shopifyFail('Select a value for an existing product option.');
    return [{ optionName: names[index], name: value }];
  });
  const inventoryItem = { sku, tracked, requiresShipping, measurement: weight === undefined ? undefined : { weight: { unit: 'KILOGRAMS', value: weight } } };
  return { ...values, ...(optionValues.length ? { optionValues } : {}), ...(Object.values(inventoryItem).some(value => value !== undefined) ? { inventoryItem } : {}) };
}
const productSelection = 'product{id title handle status variants(first:50){nodes{id sku price}}}';
const catalogFields = 'id title handle status descriptionHtml vendor productType tags seo{title description} images(first:50){nodes{id url altText}pageInfo{hasNextPage endCursor}} options{name values} variants(first:50){nodes{id title price compareAtPrice sku barcode inventoryPolicy inventoryItem{tracked requiresShipping measurement{weight{unit value}}}}pageInfo{hasNextPage endCursor}}';
function setProduct(admin: Admin, input: Record<string, unknown>, identifier: Record<string, string>) {
  return mutate(admin, 'productSet', '$input:ProductSetInput!,$identifier:ProductSetIdentifiers', 'input:$input,identifier:$identifier,synchronous:true',
    productSelection, { input, identifier });
}
async function storefrontPublication(admin: Admin): Promise<string> {
  const { currentAppInstallation } = await admin<{ currentAppInstallation: { publication: { id: string } | null } }>(
    'query StorefrontPublication { currentAppInstallation { publication { id } } }');
  if (currentAppInstallation.publication?.id) return currentAppInstallation.publication.id;

  // Ordinary Shopify apps can use the store's Online Store publication.
  let after: string | undefined;
  do {
    const { publications } = await admin<{ publications: {
      nodes: { id: string; catalog: { apps?: { nodes: { title: string }[] } } | null }[];
      pageInfo: { hasNextPage: boolean; endCursor: string };
    } }>('query OnlineStorePublication($after:String){publications(first:50,after:$after,catalogType:APP){nodes{id catalog{... on AppCatalog{apps(first:1){nodes{title}}}}}pageInfo{hasNextPage endCursor}}}', { after });
    const onlineStore = publications.nodes.find(node => node.catalog?.apps?.nodes.some(app => app.title === 'Online Store'));
    if (onlineStore) return onlineStore.id;
    after = publications.pageInfo.hasNextPage ? publications.pageInfo.endCursor : undefined;
  } while (after);
  throw shopifyFail('Shopify has no Online Store publication available. Check the Online Store sales channel in Shopify Admin. No products were created.', 422);
}

async function writeCatalog(name: ShopifyToolName, input: Record<string, unknown>, admin: Admin): Promise<CatalogResult> {
  switch (name) {
    case 'shopify_create_collections': {
      const collections = specs.shopify_create_collections.schema.parse(input).collections;
      const publication = collections.some(item => item.publishToStorefront) ? await storefrontPublication(admin) : undefined;
      return batch(collections, async (item, _index, recordPartial) => {
        const { productIds, publishToStorefront, ...fields } = item;
        const found = await admin<{ collections: { nodes: { id: string; handle: string; ruleSet: unknown }[] } }>(
          'query FindCollection($query:String!){collections(first:2,query:$query){nodes{id handle ruleSet{appliedDisjunctively}}}}', { query: 'handle:' + item.handle });
        let collection = found.collections.nodes.find(row => row.handle === item.handle);
        if (collection?.ruleSet) throw shopifyFail('This handle belongs to an automated collection. Choose a new handle for the manual collection.', 409);
        if (!collection) {
          const created = await mutate(admin, 'collectionCreate', '$input:CollectionInput!', 'input:$input', 'collection{id handle}', { input: { ...fields, products: productIds } });
          collection = created.collection as typeof collection;
        }
        if (!collection?.id) throw shopifyFail('Shopify did not confirm collection creation. Retry with the same handle.', 422);
        const id = collection.id;
        recordPartial({ collectionId: id, handle: item.handle, storefrontAvailable: false });
        if (productIds.length) {
          const definitions = productIds.map((_value, index) => '$p' + index + ':ID!').join(',');
          const checks = productIds.map((_value, index) => 'p' + index + ':hasProduct(id:$p' + index + ')').join(' ');
          const variables = { id, ...Object.fromEntries(productIds.map((value, index) => ['p' + index, value])) };
          const members = await admin<{ collection: Record<string, boolean> | null }>('query CollectionMembership($id:ID!,' + definitions + '){collection(id:$id){' + checks + '}}', variables);
          if (!members.collection) throw shopifyFail('Shopify could not verify this collection.', 422);
          const missing = productIds.filter((_value, index) => !members.collection!['p' + index]);
          if (missing.length) await mutate(admin, 'collectionAddProducts', '$id:ID!,$products:[ID!]!', 'id:$id,productIds:$products', 'collection{id}', { id, products: missing });
          const verified = await admin<{ collection: Record<string, boolean> | null }>('query CollectionMembership($id:ID!,' + definitions + '){collection(id:$id){' + checks + '}}', variables);
          if (!verified.collection || productIds.some((_value, index) => !verified.collection!['p' + index]))
            throw shopifyFail('Shopify has not confirmed all collection members yet. Retry with the same handle.', 422);
        }
        if (publishToStorefront && publication) {
          const published = await mutate(admin, 'publishablePublish', '$id:ID!,$publication:ID!', 'id:$id,input:[{publicationId:$publication}]',
            'publishable{publishedOnPublication(publicationId:$publication)}', { id, publication });
          if ((published.publishable as { publishedOnPublication?: boolean } | undefined)?.publishedOnPublication !== true)
            throw shopifyFail('The collection was saved but Shopify did not confirm storefront publication. Retry the same handle.', 422);
        }
        return { collectionId: id, handle: item.handle, ...(publishToStorefront ? { storefrontAvailable: true } : {}) };
      });
    }
    case 'shopify_create_products': {
      const products = input.products as z.infer<typeof creation>[];
      let publicationId: string | undefined;
      try {
        // Resolve the destination before creating any products in this batch.
        if (products.some(item => item.publishToStorefront)) publicationId = await storefrontPublication(admin);
      } catch (error) {
        const failure = shopifyError(error);
        if (failure.statusCode === 401) return { success: false, reconnect: true, results: [], error: failure.message };
        throw error;
      }
      const result = await batch(products, async (item, _index, recordPartial) => {
        const { variants, publishToStorefront, ...base } = item;
        const hasOptions = Boolean(base.options?.length);
        const names = hasOptions ? base.options!.map(option => option.name) : ['Title'];
        const prefix = item.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || 'product';
        const handle = prefix + '-' + createHash('sha256').update(String(input.requestId) + ':' + JSON.stringify(item)).digest('hex').slice(0, 18);
        const saved = await setProduct(admin, { ...productInput(base), handle,
          ...(publishToStorefront ? { status: 'ACTIVE' } : {}),
          ...(!hasOptions ? { productOptions: [{ name: 'Title', values: [{ name: 'Default Title' }] }] } : {}),
          variants: variants.map(row => variantInput(hasOptions ? row : { ...row, option1: 'Default Title' }, names)),
        }, { handle });
        const id = (saved.product as { id?: string } | undefined)?.id;
        if (!id) throw shopifyFail('Shopify did not return the created product.', 502);
        if (publishToStorefront && publicationId) {
          recordPartial({ ...saved, storefrontAvailable: false });
          const published = await mutate(admin, 'publishablePublish', '$id:ID!,$publication:ID!', 'id:$id,input:[{publicationId:$publication}]',
            'publishable{publishedOnPublication(publicationId:$publication)}', { id, publication: publicationId });
          if ((published.publishable as { publishedOnPublication?: boolean } | undefined)?.publishedOnPublication !== true)
            throw shopifyFail('Shopify did not confirm publication to the storefront.', 422);
        }
        return { ...saved, ...(publishToStorefront ? { storefrontAvailable: true } : {}) };
      });
      const partial = result.results.find(row => !row.success && row.result);
      if (!partial) return result.success ? result : { ...result, error: result.results.find(row => !row.success)?.error ?? result.error };
      return { ...result, error: partial.error + ' Some products were saved without confirmed storefront publication.',
        instructions: (result.instructions ? result.instructions + ' ' : '') +
          'Report which products were saved but lack confirmed publication. After resolving the error, reuse this requestId and identical unfinished inputs to update those products without duplicates.' };
    }
    case 'shopify_update_products':
      return batch(input.products as (Partial<Product> & { productId: string })[], ({ productId, ...item }) =>
        setProduct(admin, productInput(item), { id: productId }));
    case 'shopify_delete_products':
      return batch(input.productIds as string[], id => mutate(admin, 'productDelete', '$input:ProductDeleteInput!', 'input:$input', 'deletedProductId', { input: { id } }));
    case 'shopify_delete_variant':
      return batch(input.variantIds as string[], id => mutate(admin, 'productVariantsBulkDelete', '$id:ID!,$variants:[ID!]!', 'productId:$id,variantsIds:$variants', 'product{id}',
        { id: input.productId, variants: [id] }));
    case 'shopify_add_variant':
    case 'shopify_update_variant': {
      const update = name === 'shopify_update_variant';
      const changes: { variant: z.infer<typeof variant>; variantId?: string }[] = update
        ? input.variants as z.infer<typeof variantEdit>[]
        : (input.variants as z.infer<typeof addedVariant>[]).map(variant => ({ variant }));
      const result = !update || changes.some(row => optionNames.some(key => row.variant[key])) ? await admin<{ product: { options: { name: string }[] } | null }>(
        'query ProductOptions($id:ID!){product(id:$id){options{name}}}', { id: input.productId }) : null;
      if (!update && !result?.product) throw shopifyFail('Shopify could not find the product.', 404);
      const names = result?.product?.options.map(option => option.name) ?? [];
      return batch(changes, row => mutate(admin, update ? 'productVariantsBulkUpdate' : 'productVariantsBulkCreate',
        '$id:ID!,$variants:[ProductVariantsBulkInput!]!', 'productId:$id,variants:$variants', 'productVariants{id title sku price}',
        { id: input.productId, variants: [{ ...variantInput(row.variant, names), ...(row.variantId ? { id: row.variantId } : {}) }] }));
    }
    default: {
      const rule = name.endsWith('price_rule');
      const prefix = rule ? 'discountAutomatic' : 'discountCode';
      if (name.includes('_delete_')) return { success: true, ...await mutate(admin, prefix + 'Delete', '$id:ID!', 'id:$id',
        rule ? 'deletedAutomaticDiscountId' : 'deletedCodeDiscountId', { id: input.id }) };
      const update = name.includes('_update_');
      const field = rule ? 'automaticBasicDiscount' : 'basicCodeDiscount';
      const { title, percentage, amount, startsAt, endsAt, code, usageLimit, productIds, variantIds } = input.discount as z.infer<typeof codeDiscount>;
      const value = percentage !== undefined ? { percentage: percentage / 100 } :
        amount !== undefined ? { discountAmount: { amount, appliesOnEachItem: false } } : undefined;
      const data = { title, startsAt: startsAt ?? (update ? undefined : new Date().toISOString()), endsAt,
        ...(value ? { customerGets: { ...(!update ? { items: productIds || variantIds
          ? { products: { productsToAdd: productIds, productVariantsToAdd: variantIds } } : { all: true } } : {}), value } } : {}),
        ...(!rule ? { code, usageLimit, ...(!update ? { context: { all: true } } : {}) } : {}),
      };
      return { success: true, ...await mutate(admin, prefix + 'Basic' + (update ? 'Update' : 'Create'),
        '$input:' + (rule ? 'DiscountAutomaticBasicInput' : 'DiscountCodeBasicInput') + '!' + (update ? ',$id:ID!' : ''),
        field + ':$input' + (update ? ',id:$id' : ''), rule ? 'automaticDiscountNode{id}' : 'codeDiscountNode{id}',
        { input: data, ...(update ? { id: input.id } : {}) }) };
    }
  }
}

export function createShopifyTools(workingDir: string, userId?: string) {
  const aiProjectId = path.basename(workingDir).replace(/^project-/, '');
  return shopifyToolNames.map(name => ({
    name, description: specs[name].description,
    toGeminiFunction() {
      const { $schema: _schema, ...parameters } = z.toJSONSchema(specs[name].schema, { io: 'input', unrepresentable: 'any' });
      return { name, description: this.description, parameters };
    },
    async execute(raw: Record<string, unknown>) {
      try {
        const input = shopifyToolInput(name, raw);
        const { project, projectId, role, canManage, userId: actor } = await databaseActor(aiProjectId, userId, false);
        if (!['owner', 'admin', 'editor'].includes(role ?? '')) throw shopifyFail('You do not have access to use Shopify.', 403);
        await requireShopify(String(project.workspaceId));
        const state = await shopifyState(project, actor, canManage);
        const link = async (setup = 'existing', checkpoint?: { tool: string; input: Record<string, unknown>; completed: number }) => {
          const permissions = await readAgentPermissions(String(project.workspaceId), actor, false);
          if (permissions.enableShopify === 'deny' || permissions.shopifyConnect === 'deny') throw shopifyFail('Shopify authorization is set to Never allow in connector permissions.', 403);
          if (!state.store && !canManage) throw shopifyFail('Ask a project owner or workspace admin to connect the Shopify store.', 403);
          return requestConnectorLink(project, actor, 'shopify', setup === 'new' ? 'Create a Shopify store, then authorize it for this project.' : 'Authorize your Shopify store for this project.', setup, checkpoint);
        };
        if (name === 'shopify_claim_store') {
          if (!state.store || !canManage) throw shopifyFail('Only project owners and admins can manage Shopify store ownership.', 403);
          return state.store.lifecycle === 'preview'
            ? { success: true, instructions: 'The store is unclaimed. Tell the user to open the Shopify icon in the builder header and click Claim store on Shopify. After claiming, use Connect my Shopify account there. Keep the private claim link out of chat and generated files.' }
            : { success: true, adminUrl: state.store.adminUrl, instructions: 'Give the user the Shopify Admin link to manage ownership and plans.' };
        }
        if (name === 'shopify_connection_status' && input.id) {
          if (!state.store || state.needsAuthorization) throw shopifyFail('Shopify authorization is no longer active.', 409);
          const linked = await ConnectorLinkRequestModel.findOneAndUpdate({ _id: input.id, projectId, userId: actor, connector: 'shopify',
            status: 'linked', shopifyDomain: state.store.domain, resumedAt: { $exists: false }, expiresAt: { $gt: new Date() } },
            { $set: { resumedAt: new Date() }, $unset: { shopifyCheckpoint: '' } }).select('+shopifyCheckpoint').lean();
          if (!linked) throw shopifyFail('This Shopify connection has already resumed or expired.', 409);
          return { success: true, domain: state.store.domain, newStore: state.store.lifecycle === 'preview', checkpoint: linked.shopifyCheckpoint,
            instructions: linked.shopifyCheckpoint
              ? 'Continue the original request by calling the checkpoint tool with its saved unfinished input. Follow the normal approval policy. Do not repeat completed items.'
              : state.store.lifecycle === 'preview'
                ? 'The unclaimed Shopify preview store is connected for real catalog work. Create products and collections through normal approvals. Storefront catalog and carts may be locked by Shopify until claim and authorization. Do not claim automatically, invent a token, or promise checkout works.'
                : 'The Shopify connection is verified. Continue the original request without restarting setup or repeating completed writes.' };
        }
        if (name === 'shopify_connect_store' && state.store?.lifecycle === 'preview') return link();
        if (name === 'enable_shopify' || name === 'shopify_connect_store' || name === 'shopify_connection_status') {
          if (!state.store || state.needsAuthorization) return link(String(input.setup ?? 'existing'));
          return { success: true, domain: state.store.domain, instructions: 'Shopify is connected. Continue the original request without repeating authorization.' };
        }
        if (!state.store) return link();
        // Public storefront work does not require every collaborator to authorize Admin API access.
        if (name === 'shopify_get_shop_domain') return { success: true, domain: state.store.domain };
        const storefrontResult = (token: string) => ({ success: true, path: 'src/lib/shopify-storefront.js', source: shopifyBrowserSource(state.store!.domain, token),
          usage: 'Use live listProducts, productByHandle and collection helpers, never a copied catalog. Pass real variant IDs and quantities to cart helpers. Render an anchor href={checkoutLink(cart)} target="_blank" rel="noopener noreferrer" for checkout from preview or published sites. Render loading, empty, unavailable and error states. Use Shopify Admin for payments, shipping, orders and publication availability. Never embed Admin credentials or log cart IDs.' });
        if (name === 'shopify_setup_storefront' || name === 'shopify_get_storefront_token') {
          const cached = await ProjectShopify.findOne({ projectId, domain: state.store.domain }).select('+storefrontToken').lean();
          if (cached?.storefrontToken) return name === 'shopify_setup_storefront' ? storefrontResult(cached.storefrontToken) : { success: true, domain: state.store.domain };
          if (state.store.lifecycle === 'preview') return { success: false, status: 'blocked', code: 'SHOPIFY_PREVIEW_STOREFRONT_UNAVAILABLE',
            error: 'This Shopify preview grant supports catalog editing but cannot provide a public Storefront token or Bump cart access.',
            instructions: 'Keep the products and collections already created. Shopify’s native preview is available from Manage Shopify store. To finish Bump storefront setup, the owner must claim if needed and authorize an eligible Bump app on the same store. A paid plan does not repair an app installation or scope error. Do not claim or choose a plan automatically, fabricate products or carts, or call the preview checkout verified.' };
        }
        if (state.needsAuthorization) return link();
        const session = await shopifySession(projectId, actor);
        if (!session) return link();
        const { admin, store } = session;
        try {
          if (name === 'shopify_get_product') {
            const data = await admin<{ shop: { currencyCode: string }; product: unknown }>(
              'query ShopifyProduct($id:ID!){shop{currencyCode} product(id:$id){' + catalogFields + '}}', { id: input.productId });
            if (!data.product) throw shopifyFail('Shopify could not find this product.', 404);
            return { success: true, ...data };
          }
          if (name === 'shopify_search_products') {
            const data = await admin<{ products: unknown }>('query SearchShopifyProducts($query:String!,$first:Int!,$after:String){products(query:$query,first:$first,after:$after){nodes{id title handle status}pageInfo{hasNextPage endCursor}}}', input);
            return { success: true, ...data };
          }
          if (name === 'shopify_list_collections') {
            const data = await admin<{ collections: unknown }>('query ShopifyCollections($first:Int!,$after:String){collections(first:$first,after:$after){nodes{id title handle descriptionHtml seo{title description} products(first:50){nodes{id title}pageInfo{hasNextPage endCursor}}}pageInfo{hasNextPage endCursor}}}', input);
            return { success: true, ...data };
          }
          if (name === 'shopify_check_readiness') return { success: true, ...await readShopifyReadiness(admin, store) };
          if (name === 'shopify_list_products') {
            const data = await admin<{ shop: { currencyCode: string }; products: unknown }>('query StoreProducts($first:Int!,$after:String){shop{currencyCode} products(first:$first,after:$after){nodes{id title handle status descriptionHtml vendor productType tags images(first:10){nodes{url altText}} options{name values} variants(first:20){nodes{id title price sku}pageInfo{hasNextPage endCursor}}}pageInfo{hasNextPage endCursor}}}',
              { first: input.first, after: input.after });
            return { success: true, currencyCode: data.shop.currencyCode, products: data.products,
              instructions: 'Prices are decimal amounts in currencyCode. Always include the actual store currency when displaying prices.' };
          }
          if (name === 'shopify_list_discounts') {
            const data = await admin<{ discountNodes: unknown }>('query StoreDiscounts($first:Int!,$after:String){discountNodes(first:$first,after:$after){nodes{id discount{__typename ... on DiscountCodeBasic{title status codes(first:5){nodes{code}}} ... on DiscountAutomaticBasic{title status}}}pageInfo{hasNextPage endCursor}}}',
              { first: input.first, after: input.after });
            return { success: true, discounts: data.discountNodes };
          }
          if (name === 'shopify_get_storefront_token' || name === 'shopify_setup_storefront') return link();
          const result: CatalogResult = name === 'shopify_add_product_images'
            ? await addShopifyProductImages(project, store.domain, admin, shopifyImagesInput.parse(input))
            : await writeCatalog(name, input, admin);
          if (result.reconnect && result.results) {
            const outcomes = result.results;
            await ProjectShopifyGrant.deleteOne({ projectId, userId: actor, domain: store.domain });
            const key = ['productIds', 'products', 'variantIds', 'variants', 'collections', 'images'].find(key => Array.isArray(input[key]))!;
            const failed = new Set(outcomes.filter(row => !row.success).map(row => row.index));
            const items = (input[key] as unknown[]).filter((_item, index) => index >= outcomes.length || failed.has(index));
            return { ...await link('existing', { tool: name, input: { ...input, [key]: items },
              completed: outcomes.filter(row => row.success).length }), results: outcomes, failedIndex: result.failedIndex,
              instructions: 'Wait for Shopify reauthorization. The unfinished items are saved. Do not repeat successful writes.' };
          }
          return store.lifecycle === 'preview' && result.success ? { ...result,
            instructions: 'Catalog changes are saved in Shopify. Publication confirms the channel assignment only; this preview connection does not provide public Storefront access before claim. Do not claim the cart or checkout works. Keep the catalog and use the header claim/connect flow when ready.' } : result;
        } catch (error) {
          if (shopifyError(error).statusCode !== 401) throw error;
          await ProjectShopifyGrant.deleteOne({ projectId, userId: actor, domain: store.domain });
          return link();
        }
      } catch (error) {
        const failure = shopifyError(error);
        return { success: false, error: failure.message, ...(failure.code === 'SHOPIFY_NOT_CONFIGURED' || failure.statusCode === 403 ? {
          status: 'blocked', code: failure.statusCode === 403 ? 'SHOPIFY_PERMISSION_DENIED' : failure.code,
          instructions: 'Stop this run. Report the Shopify configuration or permission problem. Do not retry, edit app files, invent products or substitute another provider. Ask the owner to restore permissions before trying again.',
        } : {}) };
      }
    },
  }));
}
