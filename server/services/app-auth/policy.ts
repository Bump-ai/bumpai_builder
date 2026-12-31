import { createHash, randomBytes } from "node:crypto";
import { isLocalMode } from "../../local/config.js";
import { localPreviewUrl } from "../../local/contentUrls.js";
import { getAppOrigin } from "../../utils/appOrigin.js";
export const platformOrigin = () =>
  isLocalMode()
    ? new URL(process.env.BUMP_LOCAL_APP_ORIGIN!).origin
    : getAppOrigin();
export const googleCallbackUri = () => {
  const platform = new URL(platformOrigin());
  // Google accepts loopback HTTP callbacks, while the local Bump UI uses a
  // separate *.localhost hostname for app and preview isolation.
  const callbackOrigin = isLocalMode()
    ? `http://localhost:${platform.port}`
    : platform.origin;
  return `${callbackOrigin}/api/app-auth/google/callback`;
};
export function previewOrigin(projectId: string) {
  if (isLocalMode()) return new URL(localPreviewUrl(projectId)).origin;
  const domain = process.env.PREVIEW_DOMAIN || process.env.PUBLISHED_DOMAIN;
  if (!domain) throw new Error("Preview domain is not configured.");
  return `https://proj-${projectId}.${new URL(domain.includes("://") ? domain : `https://${domain}`).hostname}`;
}

export const opaqueToken = () => randomBytes(32).toString("base64url");
export const tokenHash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const pkceChallenge = (value: string) =>
  createHash("sha256").update(value).digest("base64url");
export function validOpaque(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}
export async function appCallback(
  value: unknown,
  project: any,
  kinds = [
    "bump",
    "google",
    "apple",
    "microsoft",
    "verify",
    "reset",
    "invite",
    "email_change_old",
    "email_change_new",
    "verify_current",
  ],
): Promise<URL> {
  if (typeof value !== "string" || value.length > 2048)
    throw new Error("Invalid app callback.");
  const url = new URL(value);
  const origins = [previewOrigin(String(project._id))];
  let liveOrigin: string | null = null;
  if (isLocalMode()) {
    const { localRunnerRuntime } = await import("../../local/runnerRuntime.js");
    liveOrigin = localRunnerRuntime.getProjectUrl(String(project.aiProjectId));
  } else if (process.env.RUNNER_POOL_V2 === "true" && project.activeRunnerId) {
    const { default: RunnerInstance } =
      await import("../../models/RunnerInstance.mongoose.js");
    const runner = await RunnerInstance.findOne({
      projectId: project._id,
      runnerId: project.activeRunnerId,
      leaseVersion: project.runnerLeaseVersion,
      environment: (process.env.BUMPAI_ENVIRONMENT || "").toLowerCase(),
      state: { $in: ["ACTIVE", "IDLE"] },
    }).select("serviceName");
    if (runner && process.env.DEV_SERVER_DOMAIN)
      liveOrigin = `https://${runner.serviceName}.${process.env.DEV_SERVER_DOMAIN}`;
  } else if (project.activeVitePodId && process.env.DEV_SERVER_DOMAIN) {
    liveOrigin = `https://pw-vite-${project.activeVitePodId.toLowerCase()}.${process.env.DEV_SERVER_DOMAIN}`;
  }
  if (liveOrigin) origins.push(new URL(liveOrigin).origin);
  if (project.publishedUrl) origins.push(new URL(project.publishedUrl).origin);
  if (project.customDomain && project.customDomainStatus === "active")
    origins.push(`https://${project.customDomain}`);
  if (
    !origins.includes(url.origin) ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname !== "/" ||
    url.searchParams.size !== 1 ||
    !kinds.includes(url.searchParams.get("bump_auth") || "") ||
    (url.protocol !== "https:" &&
      !(
        isLocalMode() &&
        url.protocol === "http:" &&
        (url.hostname.endsWith(".bump.localhost") || url.origin === liveOrigin)
      ))
  )
    throw new Error("Invalid app callback.");
  return url;
}
export function verifiedIdentity(user: Record<string, unknown>) {
  if (
    typeof user.sub !== "string" ||
    typeof user.email !== "string" ||
    !(
      user.email_verified === true ||
      (isLocalMode() &&
        process.env.NODE_ENV !== "production" &&
        /^local\|(owner|editor|viewer)$/.test(user.sub))
    )
  )
    throw new Error("Verify your Bump account email before continuing.");
  return {
    subject: user.sub,
    email: user.email,
    name: typeof user.name === "string" ? user.name.slice(0, 200) : "",
  };
}
export function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );
}
