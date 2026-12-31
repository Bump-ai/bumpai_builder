export const trafficChannels = [
  ["all", "All"], ["search", "SEO & AEO"], ["social", "Social"],
  ["referral", "Referral"], ["direct", "Direct"],
] as const;

export type TrafficChannel = typeof trafficChannels[number][0];
export interface TrafficMetrics {
  visits: number;
  views: number;
  viewsPerVisit: number;
  duration: number;
  engagement: number;
}
export type TrafficBucket = TrafficMetrics & { date: string };
export type TrafficChannelSeries = Partial<Record<Exclude<TrafficChannel, "all">, TrafficBucket[]>>;
export type TrafficBreakdown = { label: string; count: number };
export interface TrafficReport {
  published: boolean;
  trackingEnabled: boolean;
  canManageTracking: boolean;
  active: number;
  totals: TrafficMetrics;
  previousTotals: TrafficMetrics | null;
  channels: Record<TrafficChannel, number>;
  series: TrafficBucket[];
  channelSeries: TrafficChannelSeries;
  searchSeries: { engine: TrafficBucket[]; assistant: TrafficBucket[] };
  sources: TrafficBreakdown[];
  pages: TrafficBreakdown[];
  countries: TrafficBreakdown[];
  devices: TrafficBreakdown[];
  browsers: TrafficBreakdown[];
}
