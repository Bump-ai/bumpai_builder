import assert from "node:assert/strict";
import test from "node:test";
import { isExistingAppAuthIntegration, canUpgradeStockAuthProvider } from "../tools/appAuthIntegration.js";
import {readFileSync} from 'node:fs';

test('explicit runtime upgrades recognize only the exact legacy stock provider', () => {
  const current = readFileSync(new URL('../services/app-auth/template/AuthProvider.tsx.txt', import.meta.url), 'utf8').replaceAll('\r\n','\n');
  const legacy = current.replace(/signOut: async \(\) => \{\n[\s\S]*?\n  \}/, 'signOut: async () => { await client.signOut(); setUser(null); }');
  assert.equal(canUpgradeStockAuthProvider(legacy, true), true);
  assert.equal(canUpgradeStockAuthProvider(legacy.replaceAll('\n', '\r\n'), true), true);
  assert.equal(canUpgradeStockAuthProvider(legacy, false), false);
  assert.equal(canUpgradeStockAuthProvider(legacy.replace('Restoring your session…', 'Custom presentation'), true), false);
  assert.equal(canUpgradeStockAuthProvider(current, true), false);
});

test("an upgrade preserves a generated AuthPage whose customization removed the marker", () => {
  const customizedPage = `
    import { useAuth } from './AuthProvider';
    import * as client from './client';
    export function AuthPage() { return client.getAuthState(useAuth()); }
  `;
  assert.equal(isExistingAppAuthIntegration("src/integrations/bump-auth/AuthPage.tsx", customizedPage, true), true);
  assert.equal(isExistingAppAuthIntegration("src/integrations/bump-auth/AuthPage.tsx", customizedPage, false), false);
});

test("an upgrade rejects unrelated files in managed auth paths", () => {
  const unrelated = "export function AuthPage() { return <p>fake login</p>; }";
  assert.equal(isExistingAppAuthIntegration("src/integrations/bump-auth/AuthPage.tsx", unrelated, true), false);
  assert.equal(isExistingAppAuthIntegration("src/integrations/bump-auth/client.ts", unrelated, true), false);
});

test('native auth setup preserves explicitly disabled providers, including disabling every method', async () => {
  const { parseAppAuthRequest } = await import('../tools/appAuthIntegration.js');
  assert.deepEqual(parseAppAuthRequest({}).methods, ['email','google','bump']);
  assert.deepEqual(parseAppAuthRequest({ methods: [] }).methods, []);
  assert.deepEqual(parseAppAuthRequest({ methods: ['apple','microsoft'] }).methods, ['apple','microsoft']);
  for (const input of [{methods:['phone']},{methods:['email','email']},{methods:'email'},{methods:[],secret:'forbidden'}]) assert.throws(()=>parseAppAuthRequest(input));
});
