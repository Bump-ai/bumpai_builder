const REVALIDATE_CACHE_CONTROL = 'no-cache, no-store, must-revalidate';
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

function normalizedPath(filePath: string): string {
    return filePath.replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * Vite build assets have a content hash in their filename and can be cached
 * forever. Public files keep stable names and must be revalidated after every
 * Builder preview or production publish.
 */
export function getStaticAssetCacheControl(filePath: string): string {
    const normalized = normalizedPath(filePath);
    const baseName = normalized.split('/').pop() || '';
    const isViteAsset = normalized.startsWith('assets/') || normalized.includes('/assets/');
    const hasContentHash = /-[A-Za-z0-9_-]{8,}\.[^.]+$/.test(baseName);

    return isViteAsset && hasContentHash
        ? IMMUTABLE_CACHE_CONTROL
        : REVALIDATE_CACHE_CONTROL;
}

export { IMMUTABLE_CACHE_CONTROL, REVALIDATE_CACHE_CONTROL };
