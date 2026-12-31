import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import ts from "typescript";

export async function testPreviewPopup({ app, base, projectId, cookie, policy }) {
  const mainUrl = new URL(policy.platformOrigin());
  mainUrl.port = new URL(base).port;
  const main = mainUrl.origin;
  const source = await readFile(new URL("../server/services/app-auth/template/client.ts.txt", import.meta.url), "utf8");
  const client = ts.transpileModule(source.replace("import { authConfig } from './config';",
    `const authConfig = ${JSON.stringify({ projectId, origin: main })};`), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  }).outputText;
  const browser = await chromium.launch({ channel: process.env.BUMP_TEST_BROWSER_CHANNEL || undefined });
  const realFetch = globalThis.fetch;
  const savedOrigin = process.env.BUMP_LOCAL_APP_ORIGIN;
  const savedContentOrigin = process.env.BUMP_LOCAL_CONTENT_ORIGIN;
  try {
    process.env.BUMP_LOCAL_APP_ORIGIN = main;
    process.env.BUMP_LOCAL_CONTENT_ORIGIN = base;
    const preview = policy.previewOrigin(projectId);
    app.get("/builder", (req, res) => res.type("html").send(`<iframe title="Preview" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox" src="${preview}/?method=${req.query.method === "bump" ? "bump" : "google"}#/board"></iframe>`));
    app.get("/client.js", (_req, res) => res.type("text/javascript").send(client));
    app.get("/", (_req, res) => res.type("html").send(`<button disabled>Sign in</button><p></p><script type="module">
      import { initializeAuth, signInWith } from '/client.js';
      const result = await initializeAuth(), button = document.querySelector('button');
      document.querySelector('p').textContent = result.user ? 'Signed in' : result.error;
      button.onclick = () => signInWith(new URL(location.href).searchParams.get('method')).catch(e => document.querySelector('p').textContent=e.message);
      button.disabled = false;</script>`));
    globalThis.fetch = async (url, options) => {
      if (String(url) === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "fixture-token" });
      if (String(url) === "https://openidconnect.googleapis.com/v1/userinfo") return Response.json({ sub: "popup-google", email: "popup@example.test", email_verified: true });
      return realFetch(url, options);
    };
    for (const method of ["bump", "google"]) {
      const context = await browser.newContext();
      const split = cookie.indexOf("=");
      await context.addCookies([{ url: main, name: cookie.slice(0, split), value: cookie.slice(split + 1) }]);
      await context.route("**/*", async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin === main && url.pathname === "/api/app-auth/google") {
          // Playwright only intercepts the first request in an HTTP redirect chain.
          // Start a new navigation so the fixture below handles Google's chooser.
          const response = await realFetch(base + url.pathname + url.search, { redirect: "manual" });
          assert.equal(response.status, 302);
          const google = new URL(response.headers.get("location"));
          assert.equal(google.origin, "https://accounts.google.com");
          return route.fulfill({ contentType: "text/html", body: `<script>location.replace(${JSON.stringify(google.href)})</script>` });
        }
        if (url.origin === "https://accounts.google.com") {
          const callback = new URL(policy.googleCallbackUri());
          callback.searchParams.set("state", url.searchParams.get("state"));
          callback.searchParams.set("code", "fixture-code");
          return route.fulfill({ contentType: "text/html", body: `<a href="${callback.href}">Choose fixture account</a>` });
        }
        if ([main, preview, new URL(policy.googleCallbackUri()).origin].includes(url.origin)) {
          // Use the suite's actual Express routes, session, database and PKCE exchange.
          return route.continue();
        }
        return route.abort();
      });
      const page = await context.newPage();
      const diagnostics = [];
      page.on("console", message => {
        if (message.type() === "error") diagnostics.push(message.text().replace(/\?[^\s']+/g, "?…"));
      });
      page.on("requestfailed", request => diagnostics.push(new URL(request.url()).pathname + " " + request.failure()?.errorText));
      const builderUrl = main + "/builder?method=" + method;
      await page.goto(builderUrl);
      const frame = page.frameLocator("iframe");
      const pendingPopup = context.waitForEvent("page");
      await frame.getByRole("button", { name: "Sign in" }).click();
      const popup = await pendingPopup;
      if (method === "bump") await popup.getByRole("button", { name: "Allow and continue" }).click();
      else await popup.getByRole("link", { name: "Choose fixture account" }).click();
      try {
        await frame.getByText("Signed in", { exact: true }).waitFor({ timeout: 10000 });
      } catch (error) {
        const frameStatus = await frame.locator("p").innerText();
        const popupStatus = popup.isClosed() ? "closed" : await popup.locator("body").innerText();
        throw new Error(`${method} preview sign-in failed (frame: ${frameStatus}, popup: ${popupStatus}, browser: ${diagnostics.join(" | ")})`, { cause: error });
      }
      assert.equal(page.url(), builderUrl);
      assert.equal(new URL(page.frames()[1].url()).hash, "#/board");
      await context.close();
    }
  } finally {
    process.env.BUMP_LOCAL_APP_ORIGIN = savedOrigin;
    process.env.BUMP_LOCAL_CONTENT_ORIGIN = savedContentOrigin;
    globalThis.fetch = realFetch;
    await browser.close();
  }
}
