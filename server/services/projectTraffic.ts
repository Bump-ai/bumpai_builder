import { createHash } from "node:crypto";
import type { PipelineStage } from "mongoose";
import { AnalyticsPageView } from "../models/ProjectAnalytics.mongoose.js";
import { trafficChannels, type TrafficChannel, type TrafficReport, type TrafficMetrics } from "../../src/lib/builder/analytics.js";
import type { IProjectMetadata } from "../models/ProjectMetadata.mongoose.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const identifier = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const bot = /bot\b|crawler|spider|headless|lighthouse|preview|facebookexternalhit|meta-external(?:agent|fetcher)|chatgpt-user|slurp|pingdom|uptimerobot|phantomjs/i;
const aiDomains = ["chatgpt.com", "chat.openai.com", "perplexity.ai", "claude.ai", "gemini.google.com", "copilot.microsoft.com", "you.com", "grok.com", "meta.ai"];
const socialDomains = new Map([
  ["facebook.com", "facebook.com"], ["fb.com", "facebook.com"], ["fb.me", "facebook.com"],
  ["x.com", "x.com"], ["twitter.com", "x.com"], ["t.co", "x.com"],
  ["linkedin.com", "linkedin.com"], ["lnkd.in", "linkedin.com"],
  ["youtube.com", "youtube.com"], ["youtu.be", "youtube.com"], ["youtube-nocookie.com", "youtube.com"],
  ["reddit.com", "reddit.com"], ["redd.it", "reddit.com"],
  ...["instagram.com", "tiktok.com", "pinterest.com", "threads.net", "bsky.app", "discord.com", "mastodon.social"]
    .map(domain => [domain, domain] as const),
]);
const socialHosts = [...socialDomains.keys()];
const socialTags = new Map([
  ...socialDomains, ["facebook", "facebook.com"], ["fb", "facebook.com"], ["instagram", "instagram.com"],
  ["linkedin", "linkedin.com"], ["twitter", "x.com"], ["x", "x.com"], ["tiktok", "tiktok.com"],
  ["reddit", "reddit.com"], ["youtube", "youtube.com"], ["pinterest", "pinterest.com"],
]);
const searchTags = new Map([
  ["google", "google.com"], ["bing", "bing.com"], ["chatgpt", "chatgpt.com"],
  ["perplexity", "perplexity.ai"], ["claude", "claude.ai"], ["gemini", "gemini.google.com"],
  ["copilot", "copilot.microsoft.com"], ["yandex", "yandex.com"],
  ["grok", "grok.com"], ["meta_ai", "meta.ai"],
]);
const searchDomains = ["bing.com", "duckduckgo.com", "search.yahoo.com", "baidu.com", "yandex.com", "yandex.ru", "ecosia.org", "search.brave.com"];
for (const domain of [...aiDomains, ...searchDomains, "google.com"]) searchTags.set(domain, domain);

export function analyticsProjectIsPublic(project: Pick<IProjectMetadata, "publishedUrl" | "lastPublishedAt" | "publishVisibility">) {
  return Boolean(project.publishedUrl && project.lastPublishedAt && (project.publishVisibility ?? "public") === "public");
}

export function classifyTraffic(referrer: unknown, sourceTag: unknown, social: boolean) {
  const host = typeof referrer === "string" && /^[a-z\d.-]{1,253}$/i.test(referrer)
    ? referrer.toLowerCase().replace(/^www\./, "") : "";
  const tag = typeof sourceTag === "string" ? sourceTag.trim().toLowerCase() : "";
  const taggedSocial = socialTags.get(tag);
  const taggedSearch = searchTags.get(tag);
  const domain = (domains: string[]) => domains.find(value => host === value || host.endsWith("." + value));
  const ai = domain(aiDomains);
  const network = socialDomains.get(domain(socialHosts) ?? "");
  const github = domain(["github.com"]) || tag === "github" || tag === "github.com";
  const engine = /(^|\.)google\.(com|[a-z]{2}|(?:com|co)\.[a-z]{2})$/.test(host)
    ? "google.com" : domain(searchDomains);
  if (taggedSocial) return { channel: "social", source: taggedSocial };
  if (taggedSearch) return { channel: "search", source: taggedSearch };
  if (social) return { channel: "social", source: network || (github ? "github.com" : "Social campaign") };
  if (ai || engine) return { channel: "search", source: ai || engine };
  if (network) return { channel: "social", source: network };
  if (github) return { channel: "referral", source: "github.com" };
  return host ? { channel: "referral", source: host } : { channel: "direct", source: "Direct" };
}

export function analyticsPage(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 512) return "/";
  const route = value.split(/[?#]/, 1)[0].split("/").filter(Boolean).slice(0, 12);
  return "/" + route.map((segment, index) => {
    if (index > 0 && /^(auth|reset|verify|confirm|invite|callback|token|share|users?|account)$/i.test(route[index - 1])) return ":id";
    return /^[a-z][a-z0-9_-]{0,63}$/i.test(segment) && !identifier.test(segment) && !/[a-f0-9]{16,}|\d{6,}/i.test(segment) ? segment : ":id";
  }).join("/");
}

export async function recordPageView(projectId: string, payload: unknown, userAgent: string, countryCode: string) {
  if (!payload || typeof payload !== "object" || !userAgent || bot.test(userAgent)) return;
  const { id, session, page, referrer, sourceTag, social, seconds } = payload as Record<string, unknown>;
  if (typeof id !== "string" || !identifier.test(id) || typeof session !== "string" || !identifier.test(session)
    || typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 0 || seconds > 1800) return;

  const hashed = (value: string) => createHash("sha256").update(projectId).update(":").update(value).digest("hex");
  const now = new Date();
  const device = /ipad|tablet|android(?!.*mobile)/i.test(userAgent) ? "Tablet" : /mobile|iphone/i.test(userAgent) ? "Mobile" : "Desktop";
  const browser = /Edg(?:A|iOS)?\//.test(userAgent) ? "Edge" : /(?:OPR|Opera)\//.test(userAgent) ? "Opera"
    : /(?:Firefox|FxiOS)\//.test(userAgent) ? "Firefox" : /(?:Chrome|CriOS)\//.test(userAgent) ? "Chrome"
      : /Safari\//.test(userAgent) ? "Safari" : "Other";
  const country = /^[A-Z]{2}$/.test(countryCode) && countryCode !== "XX" ? countryCode : "Unknown";
  const update = {
    $setOnInsert: { projectId, session: hashed(session), at: now, page: analyticsPage(page),
      ...classifyTraffic(referrer, sourceTag, social === true), device, browser, country },
    $max: { lastSeen: now, seconds },
  };
  const filter = { _id: hashed(id), session: hashed(session) };
  try {
    await AnalyticsPageView.updateOne(filter, update, { upsert: true });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    await AnalyticsPageView.updateOne(filter, update);
  }
}

export function trafficRange(query: Record<string, unknown>, now = new Date()) {
  const utcToday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const range = typeof query.range === "string" ? query.range : "7";
  let from = utcToday - 6 * DAY;
  let until = utcToday + DAY;
  let hourly = false;
  if (range === "today" || range === "yesterday" || range === "24h") {
    from = range === "today" ? utcToday : range === "yesterday" ? utcToday - DAY : now.getTime() - DAY;
    until = range === "yesterday" ? utcToday : now.getTime();
    hourly = true;
  } else if (["7", "14", "30", "90"].includes(range)) {
    from = utcToday - (Number(range) - 1) * DAY;
  } else if (range === "custom") {
    const parse = (value: unknown) => {
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
      const date = new Date(value + "T00:00:00.000Z");
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date.getTime() : NaN;
    };
    from = parse(query.from);
    until = parse(query.to) + DAY;
    if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from || until - from > 90 * DAY
      || from < utcToday - 89 * DAY || until > utcToday + DAY) return null;
    hourly = until - from === DAY;
  }
  return { from: new Date(from), until: new Date(until), step: hourly ? HOUR : DAY, unit: hourly ? "hour" : "day" };
}

type MetricSums = { visits: number; views: number; seconds: number; engaged: number };
function metrics(row?: MetricSums): TrafficMetrics {
  const { visits, views, seconds, engaged } = row ?? { visits: 0, views: 0, seconds: 0, engaged: 0 };
  return { visits, views, viewsPerVisit: visits ? views / visits : 0, duration: visits ? seconds / visits : 0,
    engagement: visits ? 100 * engaged / visits : 0 };
}

export async function projectTraffic(projectId: string, published: boolean, range: NonNullable<ReturnType<typeof trafficRange>>, channel: TrafficChannel): Promise<Omit<TrafficReport, "trackingEnabled" | "canManageTracking">> {
  const channels = Object.fromEntries(trafficChannels.map(([key]) => [key, 0])) as TrafficReport["channels"];
  const empty = { published, active: 0, channels, totals: metrics(), previousTotals: null, series: [], channelSeries: {}, searchSeries: { engine: [], assistant: [] }, sources: [], pages: [], countries: [], devices: [], browsers: [] };
  if (!published) return empty;
  const sums = {
    visits: { $sum: 1 }, views: { $sum: "$views" }, seconds: { $sum: "$seconds" },
    engaged: { $sum: { $cond: [{ $or: [{ $gt: ["$views", 1] }, { $gte: ["$seconds", 10] }] }, 1, 0] } },
  };
  const filter = channel === "all" ? [] : [{ $match: { channel } }];
  const rank = (field: string) => [
    { $group: { _id: "$" + field, count: { $sum: 1 } } }, { $sort: { count: -1, _id: 1 } },
    { $limit: 20 }, { $project: { _id: 0, label: "$_id", count: 1 } },
  ];
  const match = { projectId, at: { $gte: range.from, $lt: range.until } };
  const timeBucket = { $dateTrunc: { date: "$start", unit: range.unit, timezone: "UTC" } };
  const groupSeries = { $group: { _id: timeBucket, ...sums } };
  const groupVisits: PipelineStage.Group = { $group: {
    _id: "$session", start: { $first: "$at" }, channel: { $first: "$channel" }, source: { $first: "$source" },
    country: { $first: "$country" }, device: { $first: "$device" }, browser: { $first: "$browser" },
    views: { $sum: 1 }, seconds: { $sum: "$seconds" },
  } };
  const sessionPipeline: PipelineStage[] = [
    { $match: match },
    { $sort: { at: 1 } },
    groupVisits,
    { $facet: {
      channels: [{ $group: { _id: "$channel", count: { $sum: 1 } } }],
      totals: [...filter, { $group: { _id: null, ...sums } }],
      series: [...filter, groupSeries],
      ...(channel === "all" ? {
        channelSeries: [{ $group: { _id: { date: timeBucket, channel: "$channel" }, ...sums } }],
      } : {}),
      ...(channel === "search" ? {
        engines: [{ $match: { channel: "search", source: { $nin: aiDomains } } }, groupSeries],
        assistants: [{ $match: { channel: "search", source: { $in: aiDomains } } }, groupSeries],
      } : {}),
      sources: [...filter, ...rank("source")],
      countries: [...filter, ...rank("country")],
      devices: [...filter, ...rank("device")],
      browsers: [...filter, ...rank("browser")],
    } as PipelineStage.Facet["$facet"] },
  ];
  const [[stats], pages, [active]] = await Promise.all([
    AnalyticsPageView.aggregate<Pick<TrafficReport, "sources" | "countries" | "devices" | "browsers"> & {
      channels: { _id: TrafficChannel; count: number }[]; totals: MetricSums[]; series: (MetricSums & { _id: Date })[];
      channelSeries?: (MetricSums & { _id: { date: Date; channel: TrafficChannel } })[];
      engines?: (MetricSums & { _id: Date })[]; assistants?: (MetricSums & { _id: Date })[];
    }>(sessionPipeline).allowDiskUse(true).option({ maxTimeMS: 5000 }),
    AnalyticsPageView.aggregate<TrafficReport["pages"][number]>([
      { $match: { ...match, ...(channel === "all" ? {} : { channel }) } }, ...rank("page"),
    ] as PipelineStage[]).allowDiskUse(true).option({ maxTimeMS: 5000 }),
    AnalyticsPageView.aggregate<{ count: number }>([
      { $match: { projectId, lastSeen: { $gte: new Date(Date.now() - 5 * 60_000) } } },
      { $group: { _id: "$session" } }, { $count: "count" },
    ]).option({ maxTimeMS: 5000 }),
  ]);
  if (!stats) return empty;
  const totals = metrics(stats.totals[0]);
  let previousTotals: TrafficMetrics | null = null;
  const now = Date.now();
  const period = range.until.getTime() - range.from.getTime();
  const previousFrom = range.from.getTime() - period;
  // Skip comparisons with partial retention or too few visits to be useful.
  if (totals.visits >= 30 && previousFrom >= now - 91 * DAY) {
    const previousUntil = Math.min(now, range.until.getTime()) - period;
    const [previous] = await AnalyticsPageView.aggregate<MetricSums>([
      { $match: { projectId, at: { $gte: new Date(previousFrom), $lt: new Date(previousUntil) } } },
      { $sort: { at: 1 } }, groupVisits, ...filter, { $group: { _id: null, ...sums } },
    ]).allowDiskUse(true).option({ maxTimeMS: 2500 }).exec().catch(() => []);
    if (previous && previous.visits >= 30) previousTotals = metrics(previous);
  }
  for (const row of stats.channels) {
    if (row._id in channels && row._id !== "all") channels[row._id] = row.count;
    channels.all += row.count;
  }
  const fill = (rows: (MetricSums & { _id: Date })[]) => {
    const byDate = new Map(rows.map(row => [row._id.getTime(), row]));
    const buckets = [];
    const start = Math.floor(range.from.getTime() / range.step) * range.step;
    for (let date = start; date < range.until.getTime(); date += range.step) {
      buckets.push({ date: new Date(date).toISOString(), ...metrics(byDate.get(date)) });
    }
    return buckets;
  };
  const channelSeries: TrafficReport["channelSeries"] = {};
  if (stats.channelSeries) {
    for (const [key] of trafficChannels) {
      if (key === "all") continue;
      channelSeries[key] = fill(stats.channelSeries.filter(row => row._id.channel === key)
        .map(row => ({ ...row, _id: row._id.date })));
    }
  }
  return { ...empty, active: active?.count ?? 0,
    totals, previousTotals, series: fill(stats.series), channelSeries, pages,
    searchSeries: stats.engines && stats.assistants ? { engine: fill(stats.engines), assistant: fill(stats.assistants) } : empty.searchSeries,
    sources: stats.sources, countries: stats.countries, devices: stats.devices, browsers: stats.browsers };
}
