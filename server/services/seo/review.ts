import { load } from "cheerio";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import type { SeoCheck, SeoFinding, SeoImpact, SeoReview } from "../../../src/lib/builder/seo.js";

type Page = { path: string; html: string };
type Source = { path: string; content: string };
export type SeoInput = {
  pages: Page[];
  source: Source[];
  robots?: string;
  sitemap?: string;
  publicUrl?: string;
  publishedHome?: string;
  live?: { ok: boolean; noindex: boolean; markdown: boolean };
  partial: boolean;
};

const placeholder = /^(?:vite(?: \+ react.*)?|react app|bump ai app|untitled(?: project)?|your (?:app|website)(?: title)?|my (?:app|website)|home|welcome|insert .+)$/i;
const normalize = (value = "") => value.replace(/\s+/g, " ").trim();
const short = (value = "") => normalize(value).slice(0, 320);
const publicFile = /^(?:src\/)?(?:app|routes|pages)\//i;
const seoSource = /<(?:h[1-6]|img|title|meta|link)\b|\b(?:description|title)\s*:/i;
const hasNoindex = (value = "") => /(?:^|[\s,])(?:noindex|none)(?:[\s,]|$)/i.test(value);

function crawlerBlocks(robots = "") {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  for (const line of robots.split(/\r?\n/)) {
    const match = line.split("#", 1)[0].match(/^\s*(user-agent|allow|disallow)\s*:\s*(.*?)\s*$/i);
    if (!match) continue;
    const [, key, value] = match;
    if (key.toLowerCase() === "user-agent") {
      if (!groups.length || groups.at(-1)!.rules.length) groups.push({ agents: [], rules: [] });
      groups.at(-1)!.agents.push(value.toLowerCase());
    } else if (value) groups.at(-1)?.rules.push({ allow: key.toLowerCase() === "allow", path: value });
  }
  const agents = ["googlebot", "bingbot", "oai-searchbot", "claude-searchbot", "perplexitybot"];
  return agents.filter(agent => {
    const specific = groups.filter(group => group.agents.includes(agent));
    const rules = (specific.length ? specific : groups.filter(group => group.agents.includes("*"))).flatMap(group => group.rules);
    const rootRules = rules.filter(rule => ["/", "/*", "/$", "/*$"].includes(rule.path));
    return rootRules.length > 0 && !rootRules.some(rule => rule.allow);
  });
}

export function sitemapProblem(xml: string, origin?: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) return "The sitemap is not valid XML.";
  const document = new XMLParser({ ignoreAttributes: true, processEntities: false }).parse(xml);
  const entries = document.urlset?.url ?? document.sitemapindex?.sitemap;
  if (!entries) return "The sitemap contains no page URLs or child sitemaps.";
  for (const entry of Array.isArray(entries) ? entries : [entries]) {
    try {
      const url = new URL(entry.loc);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash ||
        /(?:^|\/)(?::[^/]+|\[[^\]]+\]|\*[^/]*)(?:\/|$)/.test(decodeURIComponent(url.pathname))) return "The sitemap lists placeholder or non-public URLs.";
      if (origin && url.origin !== origin) return "Some sitemap URLs use a different origin from the published site.";
    } catch { return "The sitemap must use absolute page URLs."; }
  }
  return "";
}

export function reviewSeo(input: SeoInput): Pick<SeoReview, "findings" | "preview" | "partial"> {
  const findings: SeoFinding[] = [];
  const add = (id: SeoCheck, impact: SeoImpact, title: string, description: string, paths?: string[]) =>
    findings.push({ id, impact, title, description, ...(paths?.length ? { paths: [...new Set(paths)].slice(0, 12) } : {}) });
  const home = input.pages.find(page => page.path === "/");
  const homepage = load(home?.html ?? "");
  const origin = input.publicUrl ? new URL(input.publicUrl).origin : undefined;
  const description = short(homepage('meta[name="description" i]').first().attr("content"));
  const title = short(homepage("title").first().text());
  const pageBasics = Boolean(homepage("html").attr("lang") && homepage('meta[name="viewport" i]').attr("content"));
  add("basics", pageBasics ? "pass" : "medium", pageBasics ? "Page basics are set" : "Some basic page setup is missing",
    pageBasics ? "The homepage declares a document language and mobile viewport." : "Set a document language on <html> and a mobile viewport in the page head.");

  const metadata: string[] = [], social: string[] = [], structure: string[] = [], schema: string[] = [];
  const titles = new Map<string, string>(), descriptions = new Map<string, string>();
  let blockedPages = 0;
  let rendered = false;
  let structured = false;
  let repeatedMetadata = false;
  for (const { path, html } of input.pages) {
    const $ = load(html);
    const pageTitle = normalize($("title").first().text());
    const pageDescription = normalize($('meta[name="description" i]').first().attr("content"));
    const canonical = $('link[rel="canonical" i]');
    let badCanonical = canonical.length > 1;
    if (canonical.length === 1) {
      try {
        const url = new URL(canonical.attr("href") || "");
        badCanonical = !["https:", "http:"].includes(url.protocol) || Boolean(url.hash || url.search || url.username || url.password) ||
          Boolean(origin && url.origin !== origin) || (path !== "/" && url.pathname === "/");
      } catch { badCanonical = true; }
    }
    if (!pageTitle || placeholder.test(pageTitle) || pageDescription.length < 40 || placeholder.test(pageDescription) ||
      $("title").length !== 1 || $('meta[name="description" i]').length !== 1 || badCanonical) metadata.push(path);
    for (const [value, seen] of [[pageTitle, titles], [pageDescription, descriptions]] as const) {
      const key = value.toLowerCase();
      const previous = seen.get(key);
      if (value && previous) {
        repeatedMetadata = true;
        metadata.push(previous, path);
      }
      else if (value) seen.set(key, path);
    }
    if (["og:title", "og:description", "og:image"].some(property => {
      const tags = $(`meta[property="${property}"]`);
      const value = normalize(tags.first().attr("content"));
      return tags.length !== 1 || !value || placeholder.test(value);
    })) social.push(path);
    const headings = $("h1,h2,h3,h4,h5,h6").toArray();
    const content = normalize($("body").clone().find("script,style,noscript,template").remove().end().text());
    if (content.length >= 40) {
      rendered = true;
      if ($("h1").length !== 1 || !normalize($("h1").first().text()) || placeholder.test(normalize($("h1").first().text())) ||
        headings.some((heading, i) => i > 0 && Number(heading.tagName[1]) - Number(headings[i - 1].tagName[1]) > 1) ||
        $("img:not([alt]),a[href]").toArray().some(element => element.tagName === "img" || /^(click here|read more|learn more)$/i.test(normalize($(element).text())) && !$(element).attr("aria-label"))) structure.push(path);
    }
    if ($('meta[name="robots" i],meta[name="googlebot" i]').toArray().some(tag => hasNoindex($(tag).attr("content")))) blockedPages++;
    $('script[type="application/ld+json" i]').each((_, element) => {
      structured = true;
      try {
        const data = JSON.parse($(element).text());
        const valid = (item: unknown): boolean => Boolean(item && typeof item === "object" &&
          ("@type" in item && typeof item["@type"] === "string" || "@graph" in item && Array.isArray(item["@graph"]) && item["@graph"].some(valid)));
        if (!(Array.isArray(data) ? data.length && data.every(valid) : valid(data))) schema.push(path);
      } catch { schema.push(path); }
    });
  }

  // A Vite artifact can be an empty shell. Inspect bounded, saved route markup
  // without executing arbitrary project JavaScript or claiming a live render.
  const routeSources = input.source.filter(file => publicFile.test(file.path) && /\.[jt]sx$/.test(file.path) && seoSource.test(file.content)).slice(0, 40);
  for (const file of routeSources) {
    const headings = [...file.content.matchAll(/<h([1-6])\b[^>]*>/gi)].map(match => Number(match[1]));
    if (headings.length && (!headings.includes(1) || headings.some((level, index) => index > 0 && level - headings[index - 1] > 1)) ||
      /<img\b(?![^>]*\balt\s*=)[^>]*>/i.test(file.content)) structure.push(file.path);
  }
  add("structure", structure.length ? "medium" : rendered ? "pass" : "skipped",
    structure.length ? "Some pages have missing or unclear headings" : rendered ? "Page structure looks good" : "Rendered page structure could not be confirmed",
    structure.length ? "Use a clear H1, follow heading order, and give links and images useful labels." :
      rendered ? "The rendered pages checked have clear headings and descriptive content." : "The build serves a client-rendered shell. No verified rendered pages were available for this check.", structure);
  add("metadata", metadata.length ? "medium" : "pass", repeatedMetadata ? "Page titles and descriptions repeat across routes" :
    metadata.length ? "Page titles and descriptions need attention" : "Page metadata describes the site clearly",
    metadata.length ? "Use one distinct title, useful description, and a route-specific canonical where appropriate." : "Titles, descriptions, and present canonical tags are consistent on the pages checked.", metadata);
  add("social", social.length ? "low" : "pass", social.length ? "Shared-link previews need attention" : "Social link previews look good",
    social.length ? "Give each public page one Open Graph title, description, and preview image." : "Open Graph titles, descriptions, and images are present on the pages checked.", social);
  add("structuredData", schema.length ? "medium" : "pass", schema.length ? "Structured data needs attention" : "No structured data issue found",
    schema.length ? "Repair malformed or untyped JSON-LD so crawlers can read it." : structured ? "The JSON-LD checked is readable and has a schema type." : "No JSON-LD was found. Add it only where it accurately describes the visible content and helps eligible search features.", schema);

  const publishedNoindex = input.publishedHome === undefined ? undefined :
    load(input.publishedHome)('meta[name="robots" i],meta[name="googlebot" i]').toArray().some(tag => hasNoindex(tag.attribs.content));
  const indexingBlocked = Boolean(input.live?.noindex || (publishedNoindex ?? (home && blockedPages === input.pages.length)));
  if (!home || input.live?.ok === false || indexingBlocked) {
    add("indexing", "high", indexingBlocked ? "Home page is blocked from search engines" : "Home page isn’t loading",
      indexingBlocked ? "Remove unintended noindex directives from the public HTML or response headers." : "Verify the latest build has a reachable home page and publish it again.");
  } else if (input.publicUrl) {
    add("indexing", "pass", input.live?.ok ? "Home page is reachable" : "Published HTML allows indexing",
      input.live?.ok ? "The public homepage responded without an indexing block." : "The published build has no homepage noindex tag. Live HTTP headers were not checked.");
  }
  if (!indexingBlocked && home) {
    const blocked = crawlerBlocks(input.robots);
    const sitemapLine = input.robots?.match(/^\s*sitemap\s*:\s*(\S+)/im)?.[1];
    const wrongSitemap = Boolean(origin && input.sitemap && sitemapLine !== origin + "/sitemap.xml");
    const rulesIssue = !input.robots || blocked.length > 0 || wrongSitemap;
    add("robots", rulesIssue ? input.publicUrl && blocked.length ? "high" : "low" : "pass",
      rulesIssue ? input.robots ? "Crawler rules need attention" : "Crawler rules are missing" : "Crawler rules look good",
      !input.robots ? "Add a robots.txt file that allows crawlers to discover public pages." :
        blocked.length ? `Crawler rules block the homepage for ${blocked.join(", ")}.` :
          wrongSitemap ? "Point robots.txt to the live sitemap URL." : "The homepage is allowed for the search and AI crawlers checked.");
    const sitemapError = input.sitemap ? sitemapProblem(input.sitemap, origin) : "";
    add("sitemap", !input.sitemap || sitemapError ? "low" : "pass",
      !input.sitemap ? "Add a sitemap" : sitemapError ? "Sitemap needs attention" : "Sitemap looks good",
      !input.sitemap ? "A sitemap helps crawlers discover public pages and can be submitted to Google Search Console." :
        sitemapError || "The sitemap uses valid XML and absolute URLs.");
  }
  if (input.live?.markdown) add("ai", "pass", "AI assistants can see your site as Markdown", "The published site returned Markdown when requested.");
  else if (input.publicUrl && !rendered) add("ai", "low", "Make public pages readable to AI crawlers", "The published HTML is a client-rendered shell. Pre-render public content or serve a readable page before relying on search and AI discovery.");
  if (input.publicUrl && rendered && !input.publishedHome && !indexingBlocked && input.live?.ok !== false) {
    add("rendering", "pass", "Search engines see rendered page content", "The published HTML contains readable content before JavaScript runs.");
  }
  add("acquisition", input.publicUrl ? "pass" : "skipped", input.publicUrl ? "Search acquisition is available" : "Search acquisition is not applicable yet",
    input.publicUrl ? "Use the Google searches report and improve public pages around searches relevant to your audience." : "Publish the project publicly to measure search acquisition.");
  const order = ["high", "medium", "low", "pass", "skipped"];
  return {
    findings: findings.sort((a, b) => order.indexOf(a.impact) - order.indexOf(b.impact)),
    partial: input.partial || !home,
    ...(title || description ? { preview: { title, description, url: input.publicUrl } } : {}),
  };
}
