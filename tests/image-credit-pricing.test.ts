import assert from 'node:assert/strict';
import test from 'node:test';
import { imageCreditsForProviderCost } from '../server/billing/imagePricing.js';

test('image usage rounds the combined receipts once per build', () => {
  assert.equal(imageCreditsForProviderCost(0.034218 + 0.03417375), 1.52);
  assert.equal(imageCreditsForProviderCost(0.05), 1.12);
  assert.equal(imageCreditsForProviderCost(0.05, 0.01), 5.56);
  assert.equal(imageCreditsForProviderCost(0), 0);
  assert.equal(imageCreditsForProviderCost(NaN), 0);
  assert.equal(imageCreditsForProviderCost(-1), 0);
});
