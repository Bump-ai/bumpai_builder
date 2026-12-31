// File: server/server.ts
import "dotenv/config";
import fs from "node:fs";
import dotenv from "dotenv";
import "./local/preflight.js";
import { isLocalMode } from "./local/config.js";
import { assertLocalProviderCredentials } from "./local/provider.js";
import {
  beginGenerationShutdown,
  beginGenerationDrain,
  isGenerationAdmissionClosed,
  waitForGenerations,
} from "./services/generationLifecycle.js";
import { clearProcessLocks } from "./services/SocketManager.js";
import { localRoutes, startLocalContentServer } from "./local/routes.js";
import express from "express";
import cors from "cors";
import * as path from "path";
import mongoose from "mongoose";
import { Server as HttpServer } from "http";
import { Socket } from "net";

import { connectDB, closeDB } from "./services/db.js";
import { viteServerManager } from "./services/vite/ViteServerManager.js";
import { processManager } from "./services/ProcessManager.js";
import { prewarmManager } from "./services/PrewarmManager.js";
import { activeRequests } from "./ai-engine/index.js";
import { Project, Session, BuildState } from "./models.js";
import { initWebSocketServer } from "./websocket.js";
import builderTransportRoutes from "./routes/builderTransportRoutes.js";
import { loadConversationHistory } from "./conversation.js";
import { Task } from "./models/Task.mongoose.js";
import ProjectMetadata, {
  IProjectMetadata,
} from "./models/ProjectMetadata.mongoose.js";
import profileRoutes from "./routes/profileRoutes.js";
import apiKeyRoutes from "./routes/apiKeyRoutes.js";
import projectRoutes from "./routes/projectRoutes.js";
import projectShareRoutes from "./routes/projectShareRoutes.js";
import sharedPreviewRoutes from "./routes/sharedPreviewRoutes.js";
import { listPreviewCommentInbox, readPreviewCommentInbox } from "./services/PreviewCommentInbox.js";
import { listUserInbox, readUserInbox } from "./services/UserInbox.js";
import integrationRoutes from "./routes/integrationRoutes.js";
import supabaseOAuthRoutes from "./routes/supabaseOAuthRoutes.js";
import { searchConsoleOAuth } from "./routes/projectSeoRoutes.js";
import { resendOAuth } from './routes/resendRoutes.js';
import githubIntegrationRoutes, { githubWebhooks } from "./routes/githubIntegrationRoutes.js";
import supabaseEmailHookRoutes from "./routes/supabaseEmailHookRoutes.js";
import appAuthRoutes from "./routes/appAuthRoutes.js";
import appDataRoutes from "./routes/appDataRoutes.js";
import appFunctionRoutes from "./routes/appFunctionRoutes.js";
import { shopifyOAuthRoutes } from './routes/shopifyRoutes.js';
import { shopifyPublicAccountRoutes, shopifyPublicCallbackRoutes } from './routes/shopifyPublicRoutes.js';
import { shopifyWebhookRoutes } from './routes/shopifyWebhookRoutes.js';
import appPaymentsRoutes from "./routes/appPaymentsRoutes.js";
import appFunctionRuntimeRoutes from "./routes/appFunctionRuntimeRoutes.js";
import {
  AppAuthSettings,
  AppUser,
  AppSession,
  AppAuthRequest,
} from "./models/AppAuth.mongoose.js";
import appTemplateRoutes from "./routes/appTemplateRoutes.js";
import fileRoutes from "./routes/fileRoutes.js";
import uploadRoutes from "./routes/uploadRoutes.js";
import domainRoutes from "./routes/domainRoutes.js";
import workspaceRoutes from "./routes/workspaceRoutes.js";
import internalRoutes from "./routes/internalRoutes.js";
import aiSessionRoutes from "./routes/aiSessionRoutes.js";
import supportTicketRoutes from "./routes/supportTicketRoutes.js";
import contactRoutes from "./routes/contactRoutes.js";
import billingRoutes from "./routes/billingRoutes.js";
import { stripeWebhook } from "./billing/billingController.js";
import { adMeasurementAvailable, revokeAdAttribution, startAdConversionDelivery } from "./services/platformAdConversions.js";
import { assertStripeStartupConfiguration } from "./billing/stripeEnvironment.js";
import {
  requireAuth,
  attachUser,
  requireActiveAccount,
} from "./middleware/auth.js";
import { apiErrorHandler } from "./middleware/apiErrorHandler.js";
import { validateShareToken } from "./middleware/validateShareToken.js";
import { validateProjectOwnership } from "./middleware/projectOwnership.js";
import { projectCreationLimiter } from "./middleware/rateLimiting.js";
import { GENERATED_PROJECTS_ROOT, UPLOADS_ROOT } from "./utils/pathUtils.js";
import { advancedRequestManager } from "./ai-engine/index.js";
import { auth0 } from "../src/lib/auth0.js";
import jwt from "jsonwebtoken";
import {
  addPublishedAuthHandoff,
  PUBLISHED_AUTH_HANDOFF_TTL_SECONDS,
  validatePublishedReturnTo,
} from "./publishedAuth.js";

// The local launcher restarts this process when backend source changes. Read
// OAuth credentials from its private env file again so new client settings are
// picked up without restarting Next.js or discarding an active runner.
if (isLocalMode() && process.env.DOTENV_CONFIG_PATH) {
  const saved = dotenv.parse(fs.readFileSync(process.env.DOTENV_CONFIG_PATH));
  for (const key of [
    "APP_AUTH_GOOGLE_CLIENT_ID",
    "APP_AUTH_GOOGLE_CLIENT_SECRET",
  ]) {
    process.env[key] = saved[key] || "";
  }
}

const port = Number(process.env.PORT) || 3001;

// --- MAIN APP INITIALIZATION ---

const app = express();
// The local Next rewrite and deployed in-pod proxy connect over loopback.
// Trust that immediate hop for request IP based auth rate limits, but not
// arbitrary client-supplied forwarding headers.
app.set("trust proxy", "loopback");
assertStripeStartupConfiguration();
app.use((_req, res, next) => {
  if (isGenerationAdmissionClosed())
    return res.status(503).json({ error: "Server is restarting" });
  next();
});

// Static attribution for deployments that expose the API separately.
app.get("/api/studio/lineage-0d82bf6a", (_req, res) => {
  res.json({ distribution: "Bump AI Builder", family: "quartz-ae18.510e.298b" });
});

// Stripe must receive the exact raw request body for signature verification.
app.post(
  "/api/billing/webhook",
  express.raw({ type: "application/json" }),
  stripeWebhook,
);

// Supabase Auth signs the exact bytes of every generated-app email request, so
// its hook is mounted with the raw body before the shared JSON parser.
app.use(supabaseEmailHookRoutes);
app.use("/api/app-auth", appAuthRoutes);
app.use("/api/app-data", appDataRoutes);
app.use("/api/app-functions", appFunctionRoutes);
app.use("/api/app-payments", appPaymentsRoutes);
app.use(shopifyOAuthRoutes);
app.use(shopifyPublicCallbackRoutes);
app.use(shopifyWebhookRoutes);

app.use(
  cors({
    origin: isLocalMode()
      ? process.env.BUMP_LOCAL_APP_ORIGIN
      : "http://localhost:3000",
    credentials: true,
    exposedHeaders: ["X-Session-Id", "X-Project-Id"],
  }),
);
// Match the Builder WebSocket's 2 MiB command limit for its HTTP fallback.
app.use("/api/builder/command", express.json({ limit: "2mb" }));
app.post(/^\/api\/projects\/[a-f0-9]{24}\/preview-comments\/?$/i, express.json({ limit: "512kb" }));
app.post("/api/preview-share/comments", express.json({ limit: "512kb" }));
app.post('/api/internal/published-analytics', express.raw({ limit: '2kb', type: 'application/json' }));
app.use("/api/integrations/github/webhook", githubWebhooks);
app.use(express.json());
if (isLocalMode()) app.use("/api/local", localRoutes);
app.use("/api", (_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  next();
});

// Protect all /api routes except health and internals
app.use((req, res, next) => {
  if (
    !req.url.startsWith("/api/") ||
    req.url.startsWith("/api/health") ||
    req.url.startsWith("/api/internal/")
  ) {
    return next();
  }

  // Otherwise it routes into the authenticated apiRouter
  next();
});

// ✅ STATIC FILES SERVING
app.use("/uploads/avatars", express.static(path.join(UPLOADS_ROOT, "avatars")));

const apiRouter = express.Router();

// Mount Unauthenticated / Internal Routes
apiRouter.use("/internal", internalRoutes);

/**
 * PUBLIC: Published site auth endpoint.
 * Called by Cloudflare Worker redirect to authenticate users for restricted published sites.
 * Must be mounted BEFORE requireAuth middleware.
 */
apiRouter.get("/published-auth", async (req, res) => {
  try {
    const projectId = req.query.projectId as string;
    const returnTo = req.query.returnTo as string;

    if (!projectId) return res.status(400).json({ error: "Missing projectId" });
    if (!returnTo)
      return res.status(400).json({ error: "Missing returnTo URL" });

    // Ensure DB connection
    if (mongoose.connection.readyState !== 1) {
      const uri = process.env.MONGODB_URI || process.env.DATABASE_URL;
      if (!uri) throw new Error("MONGODB_URI not set");
      await mongoose.connect(uri);
    }

    const db = mongoose.connection.db;
    if (!db) throw new Error("Database not connected");

    const projectsCollection = db.collection("projectmetadatas");
    const membersCollection = db.collection("workspacemembers");

    // Convert projectId to ObjectId
    let aiProjectIdObj: any = projectId;
    try {
      aiProjectIdObj = new mongoose.Types.ObjectId(projectId);
    } catch {
      // Try string match
    }

    const project = await projectsCollection.findOne({
      aiProjectId: aiProjectIdObj,
    });
    if (!project) return res.status(404).json({ error: "Project not found" });

    const safeReturnTo = validatePublishedReturnTo(returnTo, project);
    if (!safeReturnTo) {
      return res.status(400).json({ error: "Invalid return URL" });
    }

    const visibility = project.publishVisibility || "public";

    // Public sites don't need auth
    if (visibility === "public") {
      return res.redirect(safeReturnTo.toString());
    }

    // Check Auth0 session
    const session = await auth0.getSession(req);
    if (!session || !session.user || !session.user.sub) {
      const loginReturnTo = encodeURIComponent(req.originalUrl || "");
      return res.redirect(`/auth/login?returnTo=${loginReturnTo}`);
    }

    const userSub = session.user.sub;

    // Check access based on visibility
    let allowed = false;

    if (visibility === "workspace") {
      const membership = await membersCollection.findOne({
        workspaceId: project.workspaceId,
        userId: userSub,
      });
      allowed = !!membership;
    } else if (visibility === "selected") {
      const allowedMembers = project.publishAllowedMembers || [];
      allowed = allowedMembers.includes(userSub);
    }

    if (!allowed && project.sharedWith && Array.isArray(project.sharedWith)) {
      const sharedEntry = project.sharedWith.find(
        (s: any) => s.userId === userSub,
      );
      if (sharedEntry) {
        allowed = true;
      }
    }

    if (!allowed) {
      return res.status(403).json({
        error: "Access denied",
        message: "You do not have permission to view this site.",
        visibility,
      });
    }

    // Generate a short-lived handoff token. The published-site Worker exchanges
    // it for a host-only session cookie because this app domain cannot set a
    // cookie for sites.example.com or for a customer's custom domain.
    const jwtSecret = process.env.PUBLISHED_SITE_SECRET;
    if (!jwtSecret) throw new Error("PUBLISHED_SITE_SECRET not configured");

    const token = jwt.sign(
      {
        sub: userSub,
        projectId,
        visibility,
        purpose: "published-auth-handoff",
        exp: Math.floor(Date.now() / 1000) + PUBLISHED_AUTH_HANDOFF_TTL_SECONDS,
        iat: Math.floor(Date.now() / 1000),
      },
      jwtSecret,
      { algorithm: "HS256" },
    );

    res.setHeader("Cache-Control", "private, no-store");
    res.redirect(addPublishedAuthHandoff(safeReturnTo, token));
  } catch (error: any) {
    console.error("[PublishedAuth] ❌ Error:", error);
    res.status(500).json({ error: "Internal error" });
  }
});

apiRouter.use("/profiles", profileRoutes);
apiRouter.use("/contact", contactRoutes);
apiRouter.post("/analytics/ads-opt-out", revokeAdAttribution);
apiRouter.get("/analytics/cookie-mode", (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  const country = req.get("CF-IPCountry");
  const optOutRegion = process.env.BUMPAI_ENVIRONMENT === "prod" && (country === "US" || country === "PK");
  res.json({ mode: req.get("Sec-GPC") === "1" ? "off" : optOutRegion ? "opt-out" : "opt-in",
    adMeasurement: adMeasurementAvailable() });
});
apiRouter.use("/api-key", apiKeyRoutes);
apiRouter.use("/projects", validateShareToken, projectRoutes);
apiRouter.use("/preview-share", sharedPreviewRoutes);
apiRouter.use("/projects", projectShareRoutes);
apiRouter.use("/domains", domainRoutes);
apiRouter.use("/integrations/search-console", searchConsoleOAuth);
apiRouter.use("/integrations/resend", resendOAuth);
apiRouter.use("/integrations/github", githubIntegrationRoutes);
apiRouter.use("/integrations", integrationRoutes);
apiRouter.use("/integrations/supabase", supabaseOAuthRoutes);
apiRouter.use("/app-templates", appTemplateRoutes);
apiRouter.use("/workspaces", workspaceRoutes);
apiRouter.use("/billing", billingRoutes);

// --- Authenticated Routes ---
apiRouter.use(requireAuth, attachUser, requireActiveAccount);
apiRouter.use(shopifyPublicAccountRoutes);
apiRouter.get("/inbox/preview-comments", listPreviewCommentInbox);
apiRouter.patch("/inbox/preview-comments/:id", readPreviewCommentInbox);
apiRouter.get("/inbox/notifications", listUserInbox);
apiRouter.patch("/inbox/notifications/:id", readUserInbox);
apiRouter.use("/support/tickets", supportTicketRoutes);
apiRouter.use("/uploads", uploadRoutes);
apiRouter.use("/files", fileRoutes);
apiRouter.use("/builder", builderTransportRoutes);
apiRouter.use("/", aiSessionRoutes); // Mount AI Session Routes (history, clear-memory, cancel, export, resume)

apiRouter.get("/build/latest-state", async (req, res) => {
  try {
    const latestBuild = await BuildState.findOne().sort({ timestamp: -1 });
    res.status(200).json({ success: true, buildState: latestBuild || null });
  } catch (e) {
    res
      .status(500)
      .json({ success: false, error: "Failed to fetch build state" });
  }
});

apiRouter.post("/generate", (req, res) => {
  res
    .status(405)
    .json({
      error: "Please use the WebSocket connection for generation requests.",
    });
});

app.use("/api", apiRouter);

app.use(apiErrorHandler);

let httpServer: HttpServer;
let connections = new Set<Socket>();

let stopDatabaseMaintenance = () => {};
let stopShopifyWebhooks = () => {};
let stopAppWorkloads = () => {};
let stopSecurityScans = () => {};
let stopProjectDrafts = () => {};
let stopGitHubSync = () => {};
let stopWelcomeEmail = () => {};
let stopAdConversionDelivery = () => {};
let functionBrokerServer: ReturnType<express.Express["listen"]> | undefined;
async function startServer() {
  console.log("[Server] Starting unified Bump AI server...");

  if (isLocalMode()) await assertLocalProviderCredentials();
  else if (!process.env.GEMINI_API_KEY)
    throw new Error("GEMINI_API_KEY is not set");
  if (!process.env.MONGODB_URI && !process.env.DATABASE_URL) {
    throw new Error("MONGODB_URI or DATABASE_URL is not set");
  }

  try {
    await connectDB();
    if (
      (await import("./services/app-database/config.js")).databaseConfigured()
    )
      await (
        await import("./services/app-database/postgres.js")
      ).initializeDatabaseConnector();
    await Promise.all([
      AppAuthSettings.init(),
      AppUser.init(),
      AppSession.init(),
      AppAuthRequest.init(),
    ]);
    await Promise.all([
      (await import("./models/AppAuth.mongoose.js")).AppEmailBudget.init(),
      (
        await import("./models/AppFunction.mongoose.js")
      ).initializeFunctionModels(),
      (await import("./models/AppJob.mongoose.js")).initializeJobModels(),
    ]);
    void (await import("./models/OperationalUsage.mongoose.js")).markOperationsStarted()
      .catch(() => console.warn("[Operations] Activity start time unavailable"));
    stopDatabaseMaintenance = (
      await import("./services/app-database/maintenance.js")
    ).startDatabaseMaintenance();
    stopAppWorkloads = (
      await import("./services/app-functions/maintenance.js")
    ).startAppWorkloadMaintenance();
    stopSecurityScans = (await import("./services/app-security/service.js")).startAppSecurityScans();
    stopProjectDrafts = (await import("./services/ProjectDraftService.js")).startProjectDraftMaintenance();
    stopGitHubSync = (await import("./services/github/sync.js")).startGitHubSyncMaintenance();
    stopWelcomeEmail = (await import("./services/PlatformWelcomeEmailService.js")).startWelcomeEmailDelivery();
    stopAdConversionDelivery = startAdConversionDelivery();
    const shopifyModels = await import('./models/ShopifyPublic.mongoose.js');
    await Promise.all([shopifyModels.ShopifyWebhookDelivery.init(), shopifyModels.ShopifyInstallation.init(), shopifyModels.ShopifyPublicHandoff.init()]);
    stopShopifyWebhooks = (await import('./services/shopify/webhooks.js')).startShopifyWebhookMaintenance();
    if (!isLocalMode() && process.env.BUMP_FUNCTION_RUNTIME === "gke") {
      const broker = express();
      broker.use("/api/app-function-runtime", appFunctionRuntimeRoutes);
      broker.get("/healthz", (_req, res) => res.json({ status: "ok" }));
      functionBrokerServer = broker.listen(3031, "0.0.0.0");
    }
    if (isLocalMode()) await startLocalContentServer();
  } catch (error) {
    process.exit(1);
  }

  const onListening = async () => {
    console.log(`\n🚀 Unified Bump AI Server`);
    console.log(`   HTTP: http://localhost:${port}`);
    console.log(`   WebSocket: ws://localhost:${port}`);
    console.log(
      `   Next.js UI: ${isLocalMode() ? process.env.BUMP_LOCAL_APP_ORIGIN : "http://localhost:3000"}`,
    );
    console.log(`   Uploads: ${UPLOADS_ROOT}`);
  };
  httpServer = isLocalMode()
    ? app.listen(port, "0.0.0.0", onListening)
    : app.listen(port, onListening);

  httpServer.on("connection", (socket) => {
    connections.add(socket);
    socket.on("close", () => connections.delete(socket));
  });

  // Setup WebSockets (Only if NOT the Prewarm Worker)
  if (process.env.ROLE !== "prewarm_worker") {
    initWebSocketServer(httpServer, viteServerManager);
    console.log("[Server] ✓ WebSocket server initialized");
  }

  // Checks every 15s for active AI tasks and pings their pods
  setInterval(() => {
    const activeRequests = advancedRequestManager.getActiveRequests();

    activeRequests.forEach((req) => {
      // Check if this request has a project ID attached
      if (req.metadata && req.metadata.projectId) {
        // Ping the pod to prevent Scale-to-Zero while AI is thinking/building
        viteServerManager.keepAlive(req.metadata.projectId);
      }
    });
  }, 13000);
}

let isShuttingDown = false;

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

async function gracefulShutdown(signal: string) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  stopDatabaseMaintenance();
  stopShopifyWebhooks();
  stopAppWorkloads();
  stopSecurityScans();
  stopProjectDrafts();
  stopGitHubSync();
  stopWelcomeEmail();
  stopAdConversionDelivery();
  functionBrokerServer?.close();
  console.log(`\n[Server] ${signal} received, starting graceful shutdown...`);

  const drainSeconds = Number(process.env.MAIN_BUILD_DRAIN_SECONDS || 0);
  if (drainSeconds > 0) {
    // Kubernetes removes the terminating endpoint from new traffic. Existing
    // connections may still submit work, so close admission before waiting.
    beginGenerationDrain();
    const deadline = Date.now() + drainSeconds * 1000;
    while (Date.now() < deadline) {
      const settled = await waitForGenerations(Math.min(1000, deadline - Date.now()));
      if (settled && activeRequests.size === 0 && advancedRequestManager.getActiveRequests().length === 0) break;
      if (settled) await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  beginGenerationShutdown(activeRequests.values());
  for (const request of advancedRequestManager.getActiveRequests()) {
    beginGenerationShutdown([request.abortController]);
    advancedRequestManager.updateRequestStatus(request.id, "cancelled");
  }

  setTimeout(
    () => {
      console.error("[Server] 🛑 Shutdown timed out. Forcefully exiting.");
      process.exit(1);
    },
    isLocalMode() ? 30_000 : 25_000,
  ).unref();

  let generationsDrained = false;
  try {
    try {
      generationsDrained = await waitForGenerations(isLocalMode() ? 8000 : 20_000);
      if (!generationsDrained) {
        console.warn(
          "[Server] Generation drain timed out; unfinished cloud work retains its lock until expiry.",
        );
      }
      // Runner checkpointing can take longer than the local shutdown deadline.
      // Release this process's generation locks before that work so a forced
      // exit cannot leave a cancelled Build appearing active after restart.
      if (generationsDrained || isLocalMode()) await clearProcessLocks();
      console.log("[Server] 🛑 Killing active processes...");
      await Promise.all([
        viteServerManager.stopAllServers(),
        processManager.killAll(),
      ]);
    } finally {
      if (generationsDrained || isLocalMode()) {
        await clearProcessLocks();
        activeRequests.clear();
      }
    }

    console.log(
      `[Server] 🛑 Destroying ${connections.size} active connections...`,
    );
    connections.forEach((socket) => socket.destroy());

    if (httpServer) {
      await new Promise<void>((resolve) => {
        httpServer.close((err) => {
          if (err) console.error("[Server] Error closing HTTP server:", err);
          else console.log("[Server] HTTP server closed.");
          resolve();
        });
      });
    }

    await (
      await import("./services/app-database/postgres.js")
    ).closeDatabasePools();
    await closeDB();

    console.log("[Server] ✅ Shutdown complete.");
    process.exit(0);
  } catch (error) {
    console.error("Error during shutdown:", error);
    process.exit(1);
  }
}

startServer().catch((error) => {
  console.error("[Server] Fatal error during server startup:", error);
  process.exit(1);
});
