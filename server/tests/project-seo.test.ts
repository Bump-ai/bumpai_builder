import assert from "node:assert/strict";
import test from "node:test";
import { reviewSeo } from "../services/seo/review.js";
import { matchingSearchProperty, projectSearchFilter, searchConsoleRedirectUri } from "../services/seo/searchConsole.js";

const site = "https://events.example.test/";
const head = (title: string, description: string, extra = "") => `<html lang="en"><head><title>${title}</title>
  <meta name="viewport" content="width=device-width"><meta name="description" content="${description}">
  <meta property="og:title" content="${title}"><meta property="og:description" content="${description}">
  <meta property="og:image" content="${site}cover.png">${extra}</head>`;
const description = "Discover local events from nearby groups and find something worth doing this weekend.";
const fixture = { pages: [], source: [], partial: false, publicUrl: site };

test("Google OAuth uses the localhost relay in development and the canonical HTTPS callback when hosted", () => {
  assert.equal(searchConsoleRedirectUri("http://app.bump.localhost:3100", true), "http://localhost:3100/api/integrations/search-console/callback/local");
  assert.equal(searchConsoleRedirectUri("https://devbuilder.example.com", false), "https://devbuilder.example.com/api/integrations/search-console/callback");
});

test("SEO finds route duplication, skipped headings, sitemap and malformed structured data", () => {
  const result = reviewSeo({ ...fixture, pages: [
    { path: "/", html: head("Gather Events", description) + '<body><h1>Gather Events</h1><h3>Upcoming</h3><p>Local events listed by date and neighborhood.</p><img src="/event.png"></body></html>' },
    { path: "/about", html: head("Gather Events", description, '<link rel="canonical" href="https://events.example.test/"><script type="application/ld+json">broken</script>') },
  ], robots: "User-agent: *\nDisallow: /private", sitemap: "<urlset><url><loc>/about</loc></url></urlset>" });
  assert.equal(result.findings.find(finding => finding.id === "structure")?.impact, "medium");
  assert.deepEqual(result.findings.find(finding => finding.id === "metadata")?.paths?.sort(), ["/", "/about"]);
  assert.equal(result.findings.find(finding => finding.id === "structuredData")?.impact, "medium");
  assert.match(result.findings.find(finding => finding.id === "sitemap")!.description, /absolute/);
  assert.equal(result.preview?.title, "Gather Events");
});

test("SEO flags published noindex independently of a fixed draft and detects a valid sitemap after rescan", () => {
  const home = head("Gather Events", description) + "<body><h1>Gather Events</h1><p>Find public meetings and activities by date or neighborhood.</p></body>";
  const base = { ...fixture, pages: [{ path: "/", html: home }], robots: `User-agent: *\nAllow: /\nSitemap: ${site}sitemap.xml`,
    sitemap: `<urlset><url><loc>${site}</loc></url></urlset>` };
  const blocked = reviewSeo({ ...base, publishedHome: head("Gather Events", description, '<meta name="robots" content="noindex">') });
  assert.equal(blocked.findings.find(finding => finding.id === "indexing")?.impact, "high");
  assert.equal(blocked.findings.some(finding => finding.id === "sitemap"), false);
  const repaired = reviewSeo({ ...base, publishedHome: home, live: { ok: true, noindex: false, markdown: true } });
  for (const check of ["sitemap", "robots", "indexing", "ai"]) assert.equal(repaired.findings.find(finding => finding.id === check)?.impact, "pass");
});

test("Google Search Console chooses an authorized property and fences analytics to the exact project origin", () => {
  const domain = { siteUrl: "sc-domain:example.test", permissionLevel: "siteFullUser" };
  const matching = { siteUrl: site, permissionLevel: "siteRestrictedUser" };
  assert.equal(matchingSearchProperty([domain, matching], site), matching);
  assert.equal(matchingSearchProperty([domain, { ...matching, permissionLevel: "siteUnverifiedUser" }], site), domain);
  assert.equal(matchingSearchProperty([domain], "https://notexample.test/"), undefined);
  const filter = new RegExp(projectSearchFilter(site)[0].filters[0].expression);
  assert.equal(filter.test(site + "events"), true);
  assert.equal(filter.test("https://events.example.test.evil.test/events"), false);
  assert.equal(filter.test("https://other.example.test/events"), false);
  assert.equal(filter.test("https://events-example.test/events"), false);
});
