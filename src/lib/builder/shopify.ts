export const shopifyDocs = 'https://help.shopify.com/en/manual/intro-to-shopify';
export const shopifyDomain = /^[a-z0-9][a-z0-9-]{0,61}\.myshopify\.com$/;
export const shopifyProjectPath = (id: string) => '/api/projects/' + encodeURIComponent(id) + '/shopify';
export const shopifyWorkspacePath = (id: string) => '/api/workspaces/' + encodeURIComponent(id) + '/shopify';
export const shopifyChanged = 'bump:shopify-connector-changed';
export const shopifyApprovalSkippedPrompt = 'I skipped the Shopify action. Continue where possible without repeating that action.';
export function shopifyConnectionResumeId(prompt: unknown) {
  return typeof prompt === 'string' ? /^Resume Shopify connection ([a-f0-9]{24})\.$/.exec(prompt.trim())?.[1] : undefined;
}
export const shopifySetupPrompt = 'Set up Shopify for this project. If no store is connected and I have not chosen a setup, ask whether to create a new store or connect an existing one. Use the Shopify approval and connection cards. Build a storefront that uses Shopify catalog and cart, and test it in the unpublished preview. Do not publish or select a Shopify subscription.';
export type ShopifyState = {
  enabled: boolean; configured: boolean; canManage: boolean; needsAuthorization: boolean;
  store: { domain: string; name: string; adminUrl: string; lifecycle?: 'preview' | 'merchant' } | null;
};
export type ShopifyClaimStatus = { status: 'unclaimed' | 'connected' | 'verification_failed'; domain?: string };
export type ShopifyReadiness = {
  connectionMode?: 'preview' | 'merchant';
  plan: string; setupRequired: boolean; developmentStore: boolean; planNeedsAttention: boolean;
  onlineStoreLocked: boolean | null;
  checkoutVerified: false; checkedAt: string; message: string; guidance: string;
};

export const shopifyPermissions = [
  { key: 'enableShopify', tool: 'enable_shopify', title: 'Enable Shopify', description: 'Enable Shopify features for a project.' },
  { key: 'shopifyConnect', tool: 'shopify_connect_store', title: 'Connect your Shopify store', description: 'Connect an existing Shopify store using Shopify authorization.' },
  { key: 'shopifyClaim', tool: 'shopify_claim_store', title: 'Claim your store', description: 'Open Shopify to manage store ownership and plans.' },
  { key: 'shopifyCreateProduct', tool: 'shopify_create_products', title: 'Create product', description: 'Add products with variants and images.' },
  { key: 'shopifyCreateCollection', tool: 'shopify_create_collections', title: 'Create collections', description: 'Create Shopify collections and add products to them.' },
  { key: 'shopifyUpdateProduct', tool: 'shopify_update_products', title: 'Update product', description: 'Modify product details, options, or images.' },
  { key: 'shopifyDeleteProduct', tool: 'shopify_delete_products', title: 'Delete product', description: 'Remove products from your Shopify store.' },
  { key: 'shopifyAddVariant', tool: 'shopify_add_variant', title: 'Add product variant', description: 'Create variants for a product.' },
  { key: 'shopifyUpdateVariant', tool: 'shopify_update_variant', title: 'Update product variant', description: 'Modify variant details such as price or SKU.' },
  { key: 'shopifyDeleteVariant', tool: 'shopify_delete_variant', title: 'Delete product variant', description: 'Remove a variant from an existing product.' },
  { key: 'shopifyCreateDiscount', tool: 'shopify_create_discount', title: 'Create discount code', description: 'Generate a discount code for your store.' },
  { key: 'shopifyUpdateDiscount', tool: 'shopify_update_discount', title: 'Update discount code', description: 'Modify an existing discount code.' },
  { key: 'shopifyDeleteDiscount', tool: 'shopify_delete_discount', title: 'Delete discount code', description: 'Remove a discount code from your store.' },
  { key: 'shopifyCreatePriceRule', tool: 'shopify_create_price_rule', title: 'Create price rule', description: 'Create an automatic discount for your store.' },
  { key: 'shopifyUpdatePriceRule', tool: 'shopify_update_price_rule', title: 'Update price rule', description: 'Modify an automatic discount.' },
  { key: 'shopifyDeletePriceRule', tool: 'shopify_delete_price_rule', title: 'Delete price rule', description: 'Remove an automatic discount.' },
] as const;

export const shopifyTimelineLabels = {
  enable_shopify: 'Enable Shopify', shopify_connect_store: 'Connect Shopify store',
  shopify_connection_status: 'Connected Shopify store', shopify_claim_store: 'Prepared Shopify admin link',
  shopify_create_products: 'Created products', shopify_update_products: 'Updated product', shopify_delete_products: 'Deleted products',
  shopify_add_variant: 'Added product variant', shopify_update_variant: 'Updated product variant', shopify_delete_variant: 'Deleted product variant',
  shopify_create_discount: 'Created discount code', shopify_update_discount: 'Updated discount code', shopify_delete_discount: 'Deleted discount code',
  shopify_create_price_rule: 'Created price rule', shopify_update_price_rule: 'Updated price rule', shopify_delete_price_rule: 'Deleted price rule',
  shopify_list_products: 'Fetched Shopify products', shopify_list_discounts: 'Fetched Shopify discounts', shopify_get_shop_domain: 'Fetched shop domain',
  shopify_get_storefront_token: 'Fetched storefront token', shopify_setup_storefront: 'Prepared Shopify storefront',
  shopify_check_readiness: 'Checked Shopify setup',
  shopify_add_product_images: 'Updated product',
  shopify_get_product: 'Fetched product', shopify_search_products: 'Searched products',
  shopify_create_collections: 'Created collections', shopify_list_collections: 'Fetched collections',
} as const;
export type ShopifyToolName = keyof typeof shopifyTimelineLabels;
export const isShopifyTool = (name: string): name is ShopifyToolName => Object.hasOwn(shopifyTimelineLabels, name);

export type ShopifyField = { label: string; value?: string; groups?: ShopifyField[][] };
const fieldLabels: Record<string, string> = {
  title: 'Title', descriptionHtml: 'Body', vendor: 'Vendor', productType: 'Product type', tags: 'Tags',
  options: 'Options', variants: 'Variants', images: 'Images', option1: 'Option1', option2: 'Option2', option3: 'Option3',
  name: 'Name', values: 'Values', price: 'Price', compareAtPrice: 'Compare at price', sku: 'SKU', barcode: 'Barcode',
  weight: 'Weight', inventoryPolicy: 'Inventory policy', requiresShipping: 'Requires shipping', tracked: 'Inventory management', fulfillmentService: 'Fulfillment service', publishToStorefront: 'Make available in Shopify storefront',
  status: 'Status', handle: 'Handle', productId: 'Product ID', variantId: 'Variant ID', id: 'ID', code: 'Code',
  percentage: 'Percentage', amount: 'Amount', startsAt: 'Starts at', endsAt: 'Ends at', usageLimit: 'Usage limit',
  products: 'Products', product: 'Product', productIds: 'Product IDs', variant: 'Variant', variantIds: 'Variant IDs', discount: 'Discount',
  assetId: 'Generated image', attachment: 'Attached image', filePath: 'File path', url: 'Image URL', alt: 'Alt text', mediaId: 'Shopify image ID',
  query: 'Search', seo: 'SEO', description: 'Description', collections: 'Collections', collectionId: 'Collection ID', uploadedImages: 'Saved Shopify images', matches: 'Matching products',
};
const productKeys = ['title', 'descriptionHtml', 'vendor', 'productType', 'tags', 'options', 'variants', 'images'];
const variantKeys = ['option1', 'option2', 'option3', 'price', 'compareAtPrice', 'sku', 'barcode', 'weight', 'inventoryPolicy', 'tracked', 'fulfillmentService', 'requiresShipping'];
export function shopifyText(value: unknown, max = 600) {
  return typeof value === 'string' ? value.replace(/\b(?:shp(?:at|ca|ss|pa|ua)_[\w-]+|shpatka_[\w-]+)\b/gi, '[hidden]').slice(0, max) : '';
}
function fields(value: unknown, depth: number, missing: string[] = []): ShopifyField[] {
  if (!value || typeof value !== 'object' || depth > 4) return [];
  const row = value as Record<string, unknown>;
  return [...new Set([...missing, ...Object.keys(row)])].flatMap((key): ShopifyField[] => {
    if (!Object.hasOwn(fieldLabels, key)) return [];
    const item = row[key], label = fieldLabels[key];
    if (Array.isArray(item) && item.some(part => typeof part === 'object' && part !== null)) {
      return [{ label, groups: item.slice(0, 50).map(part => fields(part, depth + 1,
        key === 'products' ? productKeys : key === 'variants' && !Object.hasOwn(part ?? {}, 'variant') ? variantKeys : [])) }];
    }
    if (item && typeof item === 'object' && !Array.isArray(item))
      return [{ label, groups: [fields(item, depth + 1, key === 'product' ? productKeys : key === 'variant' ? variantKeys : [])] }];
    const display = Array.isArray(item) ? item.filter(part => typeof part === 'string').join(', ') : item;
    return [{ label, value: typeof display === 'boolean' ? display ? 'Yes' : 'No' : typeof display === 'number' ? String(display) : shopifyText(display, 2000) || '—' }];
  });
}
export function shopifyActionFields(input: unknown) {
  const productUpdate = input && typeof input === 'object' && 'productId' in input && 'images' in input;
  return fields(input, 0, productUpdate ? ['productId', ...productKeys] : []);
}
export function readShopifyFields(input: unknown, depth = 0): ShopifyField[] {
  if (!Array.isArray(input) || depth > 4) return [];
  return input.slice(0, 30).flatMap((field): ShopifyField[] => {
    if (!field || !Object.values(fieldLabels).includes(field.label)) return [];
    const { label } = field;
    return Array.isArray(field.groups)
      ? [{ label, groups: field.groups.slice(0, 50).map((group: unknown) => readShopifyFields(group, depth + 1)) }]
      : [{ label, value: shopifyText(field.value, 2000) || '—' }];
  });
}
