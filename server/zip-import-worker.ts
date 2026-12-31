import express from "express";
import { connectDB, closeDB } from "./services/db.js";
import { requireAuth, attachUser, requireActiveAccount } from "./middleware/auth.js";
import { zipImportRoute } from "./routes/zipImportRoute.js";

async function start() {
  await connectDB({maxPoolSize: 4});
  const app = express();
  app.disable("x-powered-by");
  app.get("/health", (_req, res) => res.sendStatus(200));
  app.use("/api/projects/import", requireAuth, attachUser, requireActiveAccount, zipImportRoute);
  const server = app.listen(Number(process.env.PORT || 3211), "0.0.0.0");
  const drain = () => server.close(() => void closeDB());
  process.once("SIGTERM", drain);
  process.once("SIGINT", drain);
}
void start().catch(() => { console.error("ZIP worker startup failed"); process.exitCode = 1; });
