import type { ChatMessage } from '../models.js';
import { readRunReplyTitle } from '../../src/lib/builder/run-title.js';
import { readConnectorRequest } from '../../src/lib/builder/connectors.js';
import { isShopifyTool } from '../../src/lib/builder/shopify.js';
import { stripePermissions } from '../../src/lib/builder/stripe-payments.js';

export function waitingForResend(history: ChatMessage[], requestId: string, kind?: 'resend-approval' | 'link') {
  return history.some(entry => {
    if (entry.requestId !== requestId || !entry.stepId?.startsWith('connector-request-')) return false;
    try {
      const request = readConnectorRequest(JSON.parse(entry.content));
      if (kind && request?.kind !== kind) return false;
      return request?.kind === 'resend-approval' || (request?.kind === 'link' && request.connector === 'resend');
    } catch { return false; }
  });
}

export function waitingForStripe(history: ChatMessage[], requestId: string) {
  return history.some(entry => {
    if (entry.requestId !== requestId || !entry.stepId?.startsWith('connector-request-')) return false;
    try {
      const request = readConnectorRequest(JSON.parse(entry.content));
      return request?.kind === 'link' ? request.connector === 'stripe' : request?.kind === 'agent-approval' && stripePermissions.some(permission => permission.title === request.name);
    } catch { return false; }
  });
}

export function waitingForShopify(history: ChatMessage[], requestId: string) {
  return history.some(entry => {
    if (entry.requestId !== requestId || !entry.stepId?.startsWith('connector-request-')) return false;
    try {
      const request = readConnectorRequest(JSON.parse(entry.content));
      return request?.kind === 'link' ? request.connector === 'shopify' : request?.kind === 'agent-approval' && isShopifyTool(request.tool ?? '');
    } catch { return false; }
  });
}

export function builderRunTitle(
  history: ChatMessage[], requestId: string, outcome: 'completed' | 'cancelled' | 'failed',
  attemptedBuild: boolean, securityRepair: boolean,
): string | undefined {
  const entries = history.filter(entry => entry.requestId === requestId || entry.stepId === `edits-${requestId}`);
  const reply = [...entries].reverse().find(entry => entry.role === 'assistant');
  if (reply?.stepId?.startsWith('build-clarification-')) return;
  const security = securityRepair || entries.some(entry => entry.stepId?.startsWith('security-tool-'));
  const work = entries.some(entry => entry.isToolCall && !entry.stepId?.startsWith('run-progress-'));
  if (!attemptedBuild && !security && !work) return;
  if (outcome === 'cancelled') return security ? 'Security review stopped' : 'Run stopped';
  if (outcome === 'failed') return security ? 'Security review needs attention' : 'Run needs attention';
  if (entries.some(entry => entry.stepId?.startsWith('connector-request-') && entry.content.includes('"kind":"agent-approval"'))) return 'Waiting for approval';
  if (waitingForShopify(entries, requestId) || waitingForResend(entries, requestId, 'resend-approval')) return 'Waiting for approval';
  if (entries.some(entry => entry.stepId?.startsWith('connector-request-'))) return 'Waiting for connector access';
  const shopify = [...entries].reverse().find(entry => entry.timelineDetail?.kind === 'shopify' && entry.timelineDetail.state === 'succeeded');
  if (shopify && !attemptedBuild) return shopify.timelineDetail?.kind === 'shopify' && shopify.timelineDetail.presentation === 'connected' ? 'Enabled Shopify' : shopify.content;
  return (reply && readRunReplyTitle(reply.content)?.title) ||
    (security ? 'Reviewed selected security findings' : attemptedBuild ? 'Updated the app' : 'Completed project work');
}
