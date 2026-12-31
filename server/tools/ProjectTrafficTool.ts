import { databaseActor } from "../services/app-database/service.js";
import { analyticsProjectIsPublic, projectTraffic, trafficRange } from "../services/projectTraffic.js";
import { trafficChannels } from "../../src/lib/builder/analytics.js";

export function createProjectTrafficTool(aiProjectId: string, userId: string) {
  return {
    name: "get_project_traffic",
    description: "Read this project's published-site visitor analytics. Use channel search for the SEO & AEO dashboard, including visits, page views, sources, top pages and the split between search engines and AI assistants. This data is separate from Google Search Console and cannot measure AI citations or search impressions.",
    toGeminiFunction() {
      return { name: this.name, description: this.description, parameters: {
        type: "object",
        properties: {
          channel: { type: "string", enum: trafficChannels.map(([id]) => id), description: "Defaults to all." },
          range: { type: "string", enum: ["today", "yesterday", "24h", "7", "14", "30", "90", "custom"], description: "Defaults to the last 7 days. Dates use UTC." },
          from: { type: "string", description: "For custom ranges, inclusive start date YYYY-MM-DD." },
          to: { type: "string", description: "For custom ranges, inclusive end date YYYY-MM-DD." },
        },
        additionalProperties: false,
      } };
    },
    async execute(input: Record<string, unknown>) {
      const actor = await databaseActor(aiProjectId, userId, false);
      if (!["owner", "admin", "editor"].includes(actor.role)) return { success: false, error: "You do not have access to this project's visitor analytics." };
      const published = analyticsProjectIsPublic(actor.project);
      if (!published) return { success: false, error: "Visitor analytics are available for publicly published projects." };
      const channel = trafficChannels.find(([id]) => id === (input.channel ?? "all"))?.[0];
      const range = trafficRange(input);
      if (!channel || !range) return { success: false, error: "Choose a valid traffic channel and date range within the last 90 days." };
      const report = await projectTraffic(actor.projectId, published, range, channel);
      const breakdown = (rows: typeof report.series) => rows.reduce((total, row) => ({
        visits: total.visits + row.visits,
        pageViews: total.pageViews + row.views,
      }), { visits: 0, pageViews: 0 });
      return {
        success: true, channel, from: range.from.toISOString(), untilExclusive: range.until.toISOString(),
        trackingEnabled: actor.project.visitorAnalyticsEnabled !== false,
        totals: report.totals, previousTotals: report.previousTotals, sources: report.sources, pages: report.pages,
        series: report.series.map(({ date, visits, views }) => ({ date, visits, pageViews: views })),
        ...(channel === "search" ? {
          searchEngines: breakdown(report.searchSeries.engine),
          aiAssistants: breakdown(report.searchSeries.assistant),
        } : {}),
        note: "Sources count visits. Pages count page views. Attribution uses referrer or recognized source tags and excludes crawler requests. Use Google Search Console separately for Google search performance.",
      };
    },
  };
}
