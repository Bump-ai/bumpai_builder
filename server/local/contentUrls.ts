/** Browsers resolve *.localhost to loopback; each project retains its own origin. */
export function localContentOrigin(): string {
  return (process.env.BUMP_LOCAL_CONTENT_ORIGIN || 'http://127.0.0.1:3102').replace(/\/$/, '');
}

function siteUrl(host: string): string {
  const url = new URL(localContentOrigin());
  url.hostname = `${host}.bump.localhost`;
  return url.toString();
}

export function localPreviewUrl(projectId: string, previewId?: string): string {
  if (!/^[a-f0-9]{24}$/.test(projectId)) throw new Error('Invalid local preview project');
  if (previewId && !/^[a-f0-9]{32}$/.test(previewId)) throw new Error('Invalid run preview');
  return siteUrl(previewId ? `proj-${projectId}-${previewId}` : `preview-${projectId}`);
}

export function localPublishedUrl(subdomain: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(subdomain)) throw new Error('Invalid local published subdomain');
  return siteUrl(`${subdomain}.published`);
}
