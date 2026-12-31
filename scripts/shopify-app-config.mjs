// Generates a reviewable config only. Never installs, releases, changes distribution or reads secrets.
import { parseArgs } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { shopifyAppConfiguration } from '../server/services/shopify/app-config.ts';

const { values } = parseArgs({ options: {
  origin: { type: 'string' }, 'client-id': { type: 'string' }, name: { type: 'string' }, output: { type: 'string' },
  public: { type: 'boolean', default: false },
} });
if (!values.origin || !values['client-id'] || !values.name || !values.output) {
  console.error('Usage: node --import tsx scripts/shopify-app-config.mjs --origin <app origin> --client-id <public ID> --name <app name> --output <new .toml file>');
  process.exitCode = 1;
} else {
  const config = shopifyAppConfiguration(values.origin, values['client-id'], values.name, values.public);
  const quote = JSON.stringify;
  const text = [
    '# Review before release. The app must support installation on the target store.',
    '# Public distribution and preview-store provisioning are separate Shopify capabilities.',
    ...['client_id', 'name', 'application_url', 'embedded'].map(key => `${key} = ${quote(config[key])}`),
    '', '[access_scopes]', `scopes = ${quote(config.access_scopes.scopes)}`, 'use_legacy_install_flow = true',
    '', '[auth]', `redirect_urls = ${quote(config.auth.redirect_urls)}`,
    '', '[webhooks]', `api_version = ${quote(config.webhooks.api_version)}`, '',
    ...config.webhooks.subscriptions.flatMap(subscription => [
      '[[webhooks.subscriptions]]', ...Object.entries(subscription).map(([key, value]) => `${key} = ${quote(value)}`), '',
    ]),
  ].join('\n');
  await writeFile(values.output, text, { flag: 'wx' });
  console.log('Prepared ' + values.output + '. Nothing was installed or released. Verify distribution and register these URLs on the correct Shopify app.');
}
