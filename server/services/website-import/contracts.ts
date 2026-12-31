import { z } from 'zod';
import { createHash } from 'node:crypto';
import { websiteUrl, WebsiteImportError } from './policy.js';

export const candidateSchema = z.object({ id: z.string().uuid(), url: z.string().max(2048), route: z.string().max(2048), label: z.string().max(100), source: z.enum(['starting page', 'navigation', 'sitemap']), blocked: z.string().max(500).optional() }).strict();
export const discoverySchema = z.object({ origin: z.string().max(2048), candidates: z.array(candidateSchema).min(1).max(50), warnings: z.array(z.string().max(500)).max(50) }).strict();
export const manifestSchema = z.object({
  version: z.literal(1), origin: z.string().max(2048), capturedAt: z.iso.datetime(), warnings: z.array(z.string().max(500)).max(50),
  pages: z.array(z.object({ id: z.string().uuid(), url: z.string().max(2048), route: z.string().max(2048), title: z.string().max(180), description: z.string().max(500), reference: z.string().max(30000), metadata: z.record(z.string().max(100), z.string().max(500)), structuredData: z.array(z.string().max(4000)).max(5).optional(), links: z.array(z.object({ label: z.string().max(100), route: z.string().max(2048) }).strict()).max(100), assetIds: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(30), styles: z.array(z.string().max(500)).max(150), sha256: z.string().regex(/^[a-f0-9]{64}$/), screenshots: z.array(z.object({ viewport: z.enum(['desktop', 'mobile']), jpeg: z.string().max(400_000).regex(/^\/9j\/[A-Za-z0-9+/]*={0,2}$/) }).strict()).max(2).optional() }).strict()).min(1).max(5),
  assets: z.array(z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), sourceUrl: z.string().max(2048), localPath: z.string().regex(/^public\/imported-assets\/[a-f0-9]{64}\.(png|jpg|webp|gif|avif)$/), mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']), base64: z.string().max(2_800_000) }).strict()).max(15),
}).strict();
export function validateManifest(value: unknown, origin: string, selectedIds: string[]) {
  const manifest = manifestSchema.parse(value);
  if (manifest.origin !== origin || new Set(manifest.pages.map(p => p.route)).size !== manifest.pages.length || manifest.pages.length !== selectedIds.length || new Set(manifest.pages.map(p => p.id)).size !== selectedIds.length || manifest.pages.some(p => !selectedIds.includes(p.id))) throw new WebsiteImportError('MANIFEST', 'The captured pages do not match the approved selection.');
  for (const page of manifest.pages) if (websiteUrl(page.url, origin).pathname !== page.route) throw new WebsiteImportError('MANIFEST', 'A captured page has an invalid route.');
  for (const asset of manifest.assets) {
    websiteUrl(asset.sourceUrl, origin);
    if (!asset.localPath.includes(asset.id) || createHash('sha256').update(Buffer.from(asset.base64, 'base64')).digest('hex') !== asset.id) throw new WebsiteImportError('MANIFEST', 'An image failed its integrity check.');
  }
  if (Buffer.byteLength(JSON.stringify(manifest)) > 15 * 1024 * 1024) throw new WebsiteImportError('BUDGET', 'The captured website exceeded the stored reference limit.');
  return manifest;
}
