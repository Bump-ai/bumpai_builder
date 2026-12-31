// Only diagnostic browsers in local Docker need this host-network translation.
// It reads real public provider configuration; it never fabricates sign-in success.
async function installLocalAppAuthRouting(page, environment = process.env) {
  if (
    environment.BUMP_LOCAL_MODE !== "true" ||
    environment.NODE_ENV === "production"
  )
    return false;
  const publicOrigin = new URL(
    environment.BUMP_LOCAL_APP_ORIGIN || "http://app.bump.localhost:3100",
  );
  const apiOrigin = new URL(
    environment.BUMP_LOCAL_AUTH_API_ORIGIN ||
      "http://host.docker.internal:3101",
  );
  if (
    publicOrigin.hostname !== "app.bump.localhost" ||
    publicOrigin.protocol !== "http:" ||
    apiOrigin.hostname !== "host.docker.internal" ||
    apiOrigin.protocol !== "http:"
  )
    return false;
  await page.route(
    (url) =>
      url.origin === publicOrigin.origin &&
      /^\/api\/app-auth\/[a-f0-9]{24}\/account$/.test(url.pathname),
    async (route) => {
      const request = route.request();
      let body;
      try {
        body = request.postDataJSON();
      } catch {
        return route.continue();
      }
      if (request.method() !== "POST" || body?.action !== "config")
        return route.continue();
      try {
        const response = await route.fetch({
          url: new URL(new URL(request.url()).pathname, apiOrigin).toString(),
          headers: { "Content-Type": "application/json" },
          timeout: 10000,
          maxRedirects: 0,
          maxRetries: 0,
        });
        await route.fulfill({ response });
      } catch {
        await route.abort("failed").catch(() => {});
      }
    },
  );
  return true;
}
module.exports = { installLocalAppAuthRouting };
