// Browser diagnostics run inside Docker, while generated client configuration
// targets the developer's browser. Keep that public configuration unchanged.
const PUBLIC_ORIGIN = 'http://127.0.0.1:54321';
const CONTAINER_ORIGIN = 'http://host.docker.internal:54321';

function isLocalSupabaseRequest(input) {
  try {
    const url = input instanceof URL ? input : new URL(input);
    return url.origin === PUBLIC_ORIGIN && !url.username && !url.password &&
      (url.pathname.startsWith('/auth/v1/') || url.pathname.startsWith('/rest/v1/'));
  } catch {
    return false;
  }
}

/** Only local diagnostic/screenshot browsers use this fixed host mapping. */
async function installLocalSupabaseRouting(page, environment = process.env) {
  if (environment.BUMP_LOCAL_MODE !== 'true' || environment.NODE_ENV === 'production') return false;
  await page.route(isLocalSupabaseRequest, async route => {
    const original = new URL(route.request().url());
    // Playwright retains the original request method, body, Origin, API key and
    // user session headers. Neither credentials nor arbitrary target URLs enter
    // the bridge configuration. Redirects return to the browser for normal checks.
    const target = new URL(original.pathname + original.search, CONTAINER_ORIGIN);
    try {
      const response = await route.fetch({ url: target.toString(), timeout: 10_000, maxRedirects: 0, maxRetries: 0 });
      await route.fulfill({ response });
    } catch {
      // Playwright's raw request errors include authorization headers. Keep those
      // errors out of model-visible diagnostics and preserve the network failure.
      await route.abort('failed').catch(() => {});
    }
  });
  return true;
}

module.exports = { installLocalSupabaseRouting, isLocalSupabaseRequest };
