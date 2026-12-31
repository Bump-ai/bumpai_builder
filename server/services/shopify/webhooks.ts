import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import mongoose from 'mongoose';
import { ShopifyWebhookDelivery, ShopifyInstallation, ShopifyPublicHandoff } from '../../models/ShopifyPublic.mongoose.js';
import { ProjectShopify, ProjectShopifyGrant } from '../../models/ProjectShopify.mongoose.js';
import { ConnectorLinkRequestModel } from '../../models/ConnectorLinkRequest.mongoose.js';
import { AgentAction } from '../agentPermissions.js';
import { EnvelopeEncryptionService } from '../credentials/EnvelopeEncryptionService.js';
import { shopifyPublicAad } from './public-install.js';
import { shopifyDomain } from '../../../src/lib/builder/shopify.js';

export { shopifyWebhookPath } from './app-config.js';
export const complianceTopics = ['customers/data_request', 'customers/redact', 'shop/redact'] as const;
const topics = new Set<string>([...complianceTopics, 'app/uninstalled']);
export function verifyWebhook(body: Buffer, signature: string | undefined, secret: string | undefined) {
  if (!secret || !signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
  return timingSafeEqual(createHmac('sha256', secret).update(body).digest(), Buffer.from(signature, 'base64'));
}
export async function receiveShopifyWebhook(body: Buffer, headers: { signature?: string; topic?: string; domain?: string; id?: string; triggeredAt?: string }) {
  if (!verifyWebhook(body, headers.signature, process.env.SHOPIFY_CLIENT_SECRET)) return 401;
  if (!process.env.SHOPIFY_CLIENT_ID) return 503;
  const { topic, domain, id } = headers;
  if (!topic || !topics.has(topic) || !domain || !shopifyDomain.test(domain) || !id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return 400;
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(body.toString('utf8')); } catch { return 400; }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 400;
  const payloadDomain = topic === 'app/uninstalled' ? payload.myshopify_domain : payload.shop_domain;
  if (payloadDomain !== domain) return 400;
  const triggeredAt = new Date(headers.triggeredAt || '');
  // Timestamp is mandatory for revocation ordering. Never guess "now" on delayed uninstall.
  if (topic === 'app/uninstalled' && (!Number.isFinite(triggeredAt.getTime()) || triggeredAt.getTime() > Date.now() + 300_000)) return 400;
  const clientId = process.env.SHOPIFY_CLIENT_ID, bodyHash = createHash('sha256').update(body).digest('hex');
  const existing = await ShopifyWebhookDelivery.findOne({ clientId, deliveryId: id }).select('bodyHash domain topic').lean();
  if (existing) return existing.bodyHash === bodyHash && existing.domain === domain && existing.topic === topic ? 200 : 409;
  const encrypted = await new EnvelopeEncryptionService().encrypt(body.toString('utf8'), shopifyPublicAad(clientId + ':' + id, 'shopify-privacy'));
  try {
    await ShopifyWebhookDelivery.create({ clientId, deliveryId: id, domain, topic, bodyHash, payload: encrypted,
      ...(Number.isFinite(triggeredAt.getTime()) ? { triggeredAt } : {}), dueAt: new Date(Date.now() + 30 * 86400_000) });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    const duplicate = await ShopifyWebhookDelivery.findOne({ clientId, deliveryId: id }).lean();
    if (duplicate?.bodyHash !== bodyHash || duplicate.domain !== domain || duplicate.topic !== topic) return 409;
  }
  return 200; // Durable receipt only. Worker/operations completes the request.
}

export async function processShopifyWebhooks() {
  const jobs = await ShopifyWebhookDelivery.find({ status: 'pending' }).sort({ createdAt: 1 }).limit(30).lean();
  for (const job of jobs) {
    await mongoose.connection.transaction(async session => {
      const claimed = await ShopifyWebhookDelivery.findOneAndUpdate({ _id: job._id, status: 'pending' }, { $set: { status: 'review' } }, { session });
      if (!claimed) return;
      if (job.topic === 'app/uninstalled') {
        if (!job.triggeredAt) return; // Keep for operator investigation, never erase a new install blindly.
        await ShopifyInstallation.findOneAndUpdate({ clientId: job.clientId, domain: job.domain }, { $max: { revokedAt: job.triggeredAt } }, { upsert: true, session });
        const links = await ProjectShopify.find({ clientId: job.clientId, domain: job.domain, authorizedAt: { $lte: job.triggeredAt } }).session(session).lean();
        const projectIds = links.map(link => link.projectId);
        await ProjectShopifyGrant.deleteMany({ clientId: job.clientId, domain: job.domain, authorizedAt: { $lte: job.triggeredAt } }, { session });
        await ProjectShopify.deleteMany({ _id: { $in: links.map(link => link._id) } }, { session });
        await ShopifyPublicHandoff.deleteMany({ clientId: job.clientId, domain: job.domain, createdAt: { $lte: job.triggeredAt } }, { session });
        await ConnectorLinkRequestModel.updateMany({ projectId: { $in: projectIds }, connector: 'shopify', status: 'pending' }, { $set: { status: 'skipped' } }, { session });
        await AgentAction.updateMany({ shopifyConnectionId: { $in: links.map(link => String(link._id)) }, status: { $in: ['pending', 'approved'] } }, { $set: { status: 'skipped' } }, { session });
        await ShopifyWebhookDelivery.updateOne({ _id: job._id }, { $set: { status: 'completed', projectIds, completedAt: new Date() }, $unset: { payload: '' } }, { session });
      } else {
        // Compliance requests can concern prompts, source files, artifacts and support records,
        // not just tokens. Keep a durable case until an operator verifies the full data inventory.
        const links = await ProjectShopify.find({ clientId: job.clientId, domain: job.domain }).select('projectId').session(session).lean();
        const previous = await ShopifyWebhookDelivery.find({ clientId: job.clientId, domain: job.domain, topic: 'app/uninstalled' }).select('projectIds').session(session).lean();
        await ShopifyWebhookDelivery.updateOne({ _id: job._id }, { $set: { projectIds: [...new Set([...links.map(link => link.projectId), ...previous.flatMap(item => item.projectIds)])] } }, { session });
      }
    });
  }
}

export async function completeShopifyPrivacyCase(id: string, receipt: { operator: string; evidence: string; scope: string[] }) {
  const required = ['connector', 'projects', 'assets', 'logs', 'processors'];
  if (!/^[a-f0-9]{24}$/.test(id) || !receipt || typeof receipt.operator !== 'string' || !receipt.operator.trim()
    || typeof receipt.evidence !== 'string' || !receipt.evidence.trim() || !Array.isArray(receipt.scope)
    || !receipt.scope.every(item => typeof item === 'string') || !required.every(item => receipt.scope.includes(item)))
    throw new Error('A completion receipt must identify the operator, evidence and all reviewed data locations.');
  const row = await ShopifyWebhookDelivery.findOne({ _id: id, topic: { $in: complianceTopics }, status: 'review' }).lean();
  if (!row) throw new Error('Privacy case is not awaiting review.');
  const encrypted = await new EnvelopeEncryptionService().encrypt(JSON.stringify(receipt), shopifyPublicAad(row.clientId + ':' + row.deliveryId, 'shopify-privacy'));
  await ShopifyWebhookDelivery.updateOne({ _id: id, status: 'review' }, { $set: { status: 'completed', completedAt: new Date(), receipt: encrypted }, $unset: { payload: '' } });
}

export function startShopifyWebhookMaintenance() {
  let stopped = false, running = false;
  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      await processShopifyWebhooks();
      const overdue = await ShopifyWebhookDelivery.countDocuments({ status: { $ne: 'completed' }, dueAt: { $lt: new Date(Date.now() + 7 * 86400_000) } });
      if (overdue) console.warn(`[Shopify privacy] ${overdue} open cases are due within 7 days or overdue. Run the privacy operations CLI.`);
    } catch { console.error('[Shopify webhooks] Processing failed; durable deliveries will be retried.'); }
    finally { running = false; }
  };
  void tick();
  const timer = setInterval(() => void tick(), 30_000); timer.unref();
  return () => { stopped = true; clearInterval(timer); };
}
