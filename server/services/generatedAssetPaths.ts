function extensionForMimeType(mimeType: string): string {
  if (mimeType === 'image/jpeg') return 'jpg';
  if (mimeType === 'image/webp') return 'webp';
  if (mimeType === 'image/gif') return 'gif';
  return 'png';
}

export function sanitizeGeneratedAssetKey(assetKey: string): string {
  return assetKey
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'generated-image';
}

export function generatedAssetPublicPath(assetKey: string, sha256: string, mimeType = 'image/png'): string {
  const filename = `${sanitizeGeneratedAssetKey(assetKey)}-${sha256.slice(0, 8).toLowerCase()}.${extensionForMimeType(mimeType)}`;
  return `public/generated-assets/${filename}`;
}

export function normalizeGeneratedImageSourcePath(sourcePath: string): string {
  const withoutOrigin = sourcePath.trim().replace(/^https?:\/\/[^/]+/i, '');
  const withoutQuery = withoutOrigin.split(/[?#]/, 1)[0].replaceAll('\\', '/');
  const withoutApp = withoutQuery.replace(/^\/app\//, '').replace(/^\.\//, '');
  const runnerPath = withoutApp.startsWith('/') ? `public${withoutApp}` : withoutApp;
  if (!runnerPath || runnerPath.split('/').some((part) => part === '..' || part === '')) {
    throw new Error('The source image path is invalid.');
  }
  if (!/^(public\/|src\/assets\/|\.bumpai\/attachments\/)/.test(runnerPath)) {
    throw new Error('Source images must be inside public/, src/assets/, or .bumpai/attachments/.');
  }
  return runnerPath;
}

export function generatedAssetExtension(mimeType: string): string {
  return extensionForMimeType(mimeType);
}
