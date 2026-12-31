import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, createHmac } from 'node:crypto';
import { canonicalQuery, workerCanonicalRequest } from '../middleware/workerOriginAuth.js';

test('Worker origin canonical request is deterministic and RFC3986 encoded', () => {
  const params = new URLSearchParams();
  params.append('subdomain', 'hello world');
  params.append('projectId', '507f1f77bcf86cd799439011');
  params.append('subdomain', "a!'()*");
  const query = canonicalQuery(params);
  assert.equal(
    query,
    'projectId=507f1f77bcf86cd799439011&subdomain=a%21%27%28%29%2A&subdomain=hello%20world'
  );

  const contentHash = createHash('sha256').update('').digest('hex');
  const canonical = workerCanonicalRequest({
    method: 'get',
    path: '/api/internal/subdomain-lookup',
    query,
    contentHash,
    timestamp: '1786300000',
    nonce: 'abcdefghijklmnopqrstuvwxyzABCDEF',
    environment: 'prod'
  });
  const signature = createHmac('sha256', 'worker-origin-signing-test-key-long-enough')
    .update(canonical)
    .digest('base64url');
  assert.equal(signature.length, 43);
  assert.match(canonical, /^GET\n\/api\/internal\/subdomain-lookup\n/);
  assert.match(canonical, /\nprod$/);
});
