import assert from 'node:assert/strict';
import test from 'node:test';
import { customDomainCnameTarget, customDomainRoutingRecord } from '../controllers/domainController.js';

test('customer domains receive the environment SaaS CNAME target', () => {
  assert.equal(customDomainCnameTarget('sites.example.com'), 'router.sites.example.com');
  assert.equal(customDomainCnameTarget('devsites.example.com'), 'router.devsites.example.com');
});

test('routing records bind one entered hostname to one target', () => {
  assert.deepEqual(
    customDomainRoutingRecord('customer.example', 'router.sites.example.com'),
    { type: 'CNAME', name: 'customer.example', value: 'router.sites.example.com' },
  );
});
