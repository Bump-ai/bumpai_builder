import express from 'express';
import { receiveShopifyWebhook, shopifyWebhookPath } from '../services/shopify/webhooks.js';

export const shopifyWebhookRoutes = express.Router();
// Must be mounted before express.json(), auth and user rate limiting.
shopifyWebhookRoutes.post(shopifyWebhookPath, express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!Buffer.isBuffer(req.body)) { res.sendStatus(400); return; }
  try {
    res.sendStatus(await receiveShopifyWebhook(req.body, {
      signature: req.get('x-shopify-hmac-sha256'), topic: req.get('x-shopify-topic'), domain: req.get('x-shopify-shop-domain'),
      id: req.get('x-shopify-webhook-id'), triggeredAt: req.get('x-shopify-triggered-at'),
    }));
  } catch { res.sendStatus(503); } // Never acknowledge a delivery lost to a database/KMS outage.
});
