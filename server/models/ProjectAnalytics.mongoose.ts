import mongoose from "mongoose";

const pageView = new mongoose.Schema({
  _id: { type: String, required: true },
  projectId: { type: String, required: true },
  session: { type: String, required: true },
  at: { type: Date, required: true },
  lastSeen: { type: Date, required: true },
  page: { type: String, required: true },
  channel: { type: String, required: true },
  source: { type: String, required: true },
  country: { type: String, required: true },
  device: { type: String, required: true },
  browser: { type: String, required: true },
  seconds: { type: Number, required: true },
}, { versionKey: false });
pageView.index({ at: 1 }, { expireAfterSeconds: 91 * 86400 });
pageView.index({ projectId: 1, at: 1 });
pageView.index({ projectId: 1, lastSeen: 1 });

export const AnalyticsPageView = mongoose.model("AnalyticsPageView", pageView);
