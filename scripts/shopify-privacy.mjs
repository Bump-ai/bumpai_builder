// Privileged operations CLI. Run with the API's environment/KMS identity, never expose it to storefronts.
import { parseArgs } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import mongoose from 'mongoose';
import { ShopifyWebhookDelivery } from '../server/models/ShopifyPublic.mongoose.ts';
import { processShopifyWebhooks, completeShopifyPrivacyCase } from '../server/services/shopify/webhooks.ts';
import { EnvelopeEncryptionService } from '../server/services/credentials/EnvelopeEncryptionService.ts';
import { shopifyPublicAad } from '../server/services/shopify/public-install.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { id: { type: 'string' }, output: { type: 'string' }, receipt: { type: 'string' } } });
const command = positionals[0];
if (!['list', 'process', 'export', 'complete'].includes(command) || !process.env.MONGODB_URI) {
  throw new Error('Set MONGODB_URI and the API credential environment. Usage: shopify-privacy.mjs list|process|export --id ID --output NEW_FILE|complete --id ID --receipt FILE');
}
try {
  await mongoose.connect(process.env.MONGODB_URI);
  if (command === 'process') { await processShopifyWebhooks(); console.log('Processed pending deliveries. Privacy cases still require operator review.'); }
  if (command === 'list') {
    const cases = await ShopifyWebhookDelivery.find({ status: { $ne: 'completed' } }).select('topic status dueAt createdAt').sort({ dueAt: 1 }).lean();
    console.log(JSON.stringify(cases, null, 2)); // Deliberately excludes customer/shop identifiers and payloads.
  }
  if (command === 'export') {
    if (!values.output || !/^[a-f0-9]{24}$/.test(values.id || '')) throw new Error('Supply an ID and a new secure output filename.');
    const row = await ShopifyWebhookDelivery.findById(values.id).select('+payload').lean();
    if (!row?.payload) throw new Error('No retained payload for this case.');
    const payload = await new EnvelopeEncryptionService().decrypt(row.payload, shopifyPublicAad(row.clientId + ':' + row.deliveryId, 'shopify-privacy'));
    await writeFile(values.output, JSON.stringify({ id: row._id, topic: row.topic, projectIds: row.projectIds, dueAt: row.dueAt, request: JSON.parse(payload) }, null, 2), { flag: 'wx', mode: 0o600 });
    console.log('Exported to the requested file. Restrict access and securely remove the working copy after fulfillment.');
  }
  if (command === 'complete') {
    if (!values.receipt || !values.id) throw new Error('Supply a case ID and a completion receipt file.');
    await completeShopifyPrivacyCase(values.id, JSON.parse(await readFile(values.receipt, 'utf8')));
    console.log('Recorded completion evidence and removed the webhook payload.');
  }
} finally { await mongoose.disconnect(); }
