import express from "express";
import rateLimit from "express-rate-limit";
import ProjectMetadata from "../models/ProjectMetadata.mongoose.js";
import { trafficChannels } from "../../src/lib/builder/analytics.js";
import { analyticsProjectIsPublic, projectTraffic, trafficRange } from "../services/projectTraffic.js";
import projectSeoRoutes from "./projectSeoRoutes.js";

const router = express.Router({ mergeParams: true });
router.use(rateLimit({ windowMs: 60_000, limit: 120, keyGenerator: req => req.userId! }));
router.use((req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  if (!["owner", "admin", "editor"].includes(req.userProjectRole || "")) { res.sendStatus(403); return; }
  next();
});
const canManageSettings = (req: express.Request) => ["owner", "admin"].includes(req.userProjectRole || "");
router.use("/seo", projectSeoRoutes);

router.get("/", async (req, res) => {
  const range = trafficRange(req.query);
  if (!range) { res.status(400).json({ error: "Choose a valid date range within the last 90 days." }); return; }
  const channel = trafficChannels.find(([key]) => key === req.query.channel)?.[0] ?? "all";
  const project = req.project;
  const report = await projectTraffic(String(project._id), analyticsProjectIsPublic(project), range, channel);
  res.json({ ...report, trackingEnabled: project.visitorAnalyticsEnabled !== false, canManageTracking: canManageSettings(req) });
});

router.patch("/settings", async (req, res) => {
  if (!canManageSettings(req)) { res.sendStatus(403); return; }
  const { enabled } = req.body ?? {};
  if (typeof enabled !== "boolean") { res.sendStatus(400); return; }
  await ProjectMetadata.updateOne({ _id: req.project._id, status: { $ne: "deleted" } }, { $set: { visitorAnalyticsEnabled: enabled } });
  res.json({ enabled });
});

export default router;
