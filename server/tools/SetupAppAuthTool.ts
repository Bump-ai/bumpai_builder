import path from "node:path";
import { readFile } from "node:fs/promises";
import ProjectMetadata from "../models/ProjectMetadata.mongoose.js";
import {
  AppAuthSettings,
  AppUser,
  AppSession,
  AppAuthRequest,
} from "../services/app-auth/store.js";
import { checkProjectAccess } from "../utils/workspaceUtils.js";
import { platformOrigin } from "../services/app-auth/policy.js";
import { emailReady } from "../services/app-auth/email.js";
import { RemoteExecutionService } from "../services/RemoteExecutionService.js";
import {
  isExistingAppAuthIntegration,
  canUpgradeStockAuthProvider,
  canUpgradeStockAccountSettings,
  APP_AUTH_METHODS,
  parseAppAuthRequest,
} from "./appAuthIntegration.js";
export { APP_AUTH_METHODS, parseAppAuthRequest } from "./appAuthIntegration.js";
import { BUMP_FIST_PATH } from "../../src/lib/bump-brand.js";
import { databaseConfigured } from "../services/app-database/config.js";
import { ensureProjectBackend } from "../services/app-database/service.js";
import { providerAvailability } from "../services/app-auth/management.js";
export class SetupAppAuthTool {
  name = "setup_app_auth";
  description =
    "Install or upgrade Bump-managed visitor accounts. Returns files, provider availability and integration instructions for Email, Google, Bump AI, Apple and Microsoft. No credentials accepted.";
  constructor(
    private readonly workingDir: string,
    private readonly requestingUserId?: string,
  ) {}
  toGeminiFunction() {
    return {
      name: this.name,
      description: this.description,
      parameters: {
        type: "object",
        properties: {
          methods: {
            type: "array",
            items: { type: "string", enum: [...APP_AUTH_METHODS] },
            description:
              "Requested methods. Defaults to email, google and bump.",
          },
          restoreMaintainedClient: {
            type: "boolean",
            description:
              "Back up and upgrade client.ts and recognized stock AuthProvider and AccountSettings components. Preserve customized screens.",
          },
        },
        additionalProperties: false,
      },
    };
  }
  async execute(value: unknown, options?: { abortSignal?: AbortSignal }) {
    const { methods, restoreMaintainedClient } = parseAppAuthRequest(value);
    const aiProjectId = path.basename(this.workingDir).replace(/^project-/, "");
    const project = await ProjectMetadata.findOne({
      aiProjectId,
      status: { $ne: "deleted" },
    });
    const access =
      project && this.requestingUserId
        ? await checkProjectAccess(project, this.requestingUserId)
        : null;
    if (!access?.hasAccess || !["owner", "admin"].includes(access.role))
      return {
        success: false,
        code: "APP_AUTH_PERMISSION_REQUIRED",
        instructions: ["An app owner or workspace admin must enable login."],
      };
    if (databaseConfigured()) await ensureProjectBackend(String(project._id));
    const previousSettings = await AppAuthSettings.findOne({
      projectId: project._id,
    });
    const requested =
      value && typeof value === "object" && "methods" in value
        ? methods
        : previousSettings
          ? previousSettings.methods
          : methods;
    const available = providerAvailability();
    const enabled = requested.filter(
      (method: keyof typeof available) => available[method],
    );
    const unavailable = requested.filter(
      (method: keyof typeof available) => !available[method],
    );
    if (requested.length > 0 && !enabled.length)
      return {
        success: false,
        code: "APP_AUTH_CONFIGURATION_REQUIRED",
        available,
        instructions: [
          "The requested providers need platform configuration in Users → Settings. Do not fabricate accounts or working provider buttons.",
        ],
      };
    const root = "src/integrations/bump-auth";
    const config = { projectId: String(project._id), origin: platformOrigin() };
    const files: Record<string, string> = {
      [`${root}/config.ts`]: `// Bump-managed app authentication. Public routing configuration only.\nexport const authConfig = ${JSON.stringify(config, null, 2)};\n`,
      [`${root}/BumpLogo.tsx`]: `// Bump-managed app authentication. Official Bump AI logo; preserve its geometry.\nexport function BumpLogo({ className }: { className?: string }) {\n  return <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="20" height="20" fill="currentColor" fillRule="evenodd" aria-hidden="true" focusable="false" className={className} style={{ flexShrink: 0 }}><path d=${JSON.stringify(BUMP_FIST_PATH)} /></svg>;\n}\n`,
    };
    for (const name of [
      "client.ts",
      "AuthProvider.tsx",
      "AuthPage.tsx",
      "AccountSettings.tsx",
    ])
      files[`${root}/${name}`] = await readFile(
        new URL(`../services/app-auth/template/${name}.txt`, import.meta.url),
        "utf8",
      );
    const paths = new Set(
      (await RemoteExecutionService.listFiles(aiProjectId, "src", true)).map(
        (file) => file.replace(/^\.\//, "").replace(/^\/app\//, ""),
      ),
    );
    const created: string[] = [],
      preserved: string[] = [];
    let clientBackupPath: string | null = null;
    let previousClient: string | null = null;
    let providerBackupPath: string | null = null;
    let previousProvider: string | null = null;
    let settingsBackup: { path: string; source: string } | undefined;
    // Inspect all collisions before writing any source or enabling accounts.
    for (const file of Object.keys(files)) {
      options?.abortSignal?.throwIfAborted();
      if (paths.has(file)) {
        const existing = await RemoteExecutionService.readFile(
          aiProjectId,
          file,
        );
        if (
          !isExistingAppAuthIntegration(file, existing, restoreMaintainedClient)
        )
          throw new Error(
            `Inspect the existing ${file} before replacing its integration.`,
          );
        if (
          file.endsWith("/client.ts") &&
          restoreMaintainedClient &&
          existing !== files[file]
        ) {
          clientBackupPath = `${root}/client.ts.backup-${Date.now()}.txt`;
          if (paths.has(clientBackupPath))
            throw new Error(
              "Authentication client backup path already exists.",
            );
          previousClient = existing;
        } else if (file.endsWith('/AuthProvider.tsx') && canUpgradeStockAuthProvider(existing, restoreMaintainedClient)) {
          providerBackupPath = `${root}/AuthProvider.tsx.backup-${Date.now()}.txt`;
          if (paths.has(providerBackupPath)) throw new Error('Authentication provider backup path already exists.');
          previousProvider = existing;
        } else if (file.endsWith('/AccountSettings.tsx') && canUpgradeStockAccountSettings(existing, restoreMaintainedClient)) {
          settingsBackup = { path: `${file}.backup-${Date.now()}.txt`, source: existing };
          if (paths.has(settingsBackup.path)) throw new Error('Account settings backup path already exists.');
        } else if (!file.endsWith("/config.ts")) preserved.push(file);
      }
    }
    if (clientBackupPath && previousClient !== null) {
      options?.abortSignal?.throwIfAborted();
      await RemoteExecutionService.writeFile(
        aiProjectId,
        clientBackupPath,
        previousClient,
      );
    }
    if (providerBackupPath && previousProvider !== null) {
      options?.abortSignal?.throwIfAborted();
      await RemoteExecutionService.writeFile(aiProjectId, providerBackupPath, previousProvider);
    }
    for (const [file, source] of Object.entries(files)) {
      options?.abortSignal?.throwIfAborted();
      if (preserved.includes(file)) continue;
      if (file.endsWith('/AccountSettings.tsx') && settingsBackup)
        await RemoteExecutionService.writeFile(aiProjectId, settingsBackup.path, settingsBackup.source);
      await RemoteExecutionService.writeFile(aiProjectId, file, source);
      created.push(file);
    }
    await Promise.all([
      AppAuthSettings.init(),
      AppUser.init(),
      AppSession.init(),
      AppAuthRequest.init(),
    ]);
    await AppAuthSettings.updateOne(
      { projectId: project._id },
      { $set: { methods: enabled }, $setOnInsert: { signupEnabled: true } },
      { upsert: true, runValidators: true },
    );
    return {
      success: true,
      setupComplete: unavailable.length === 0,
      created,
      preserved,
      restoredClient: Boolean(clientBackupPath),
      clientBackupPath,
      restoredProvider: Boolean(providerBackupPath),
      providerBackupPath,
      accountSettingsBackupPath: settingsBackup?.path ?? null,
      enabled,
      unavailable,
      instructions: [
        ...(enabled.length === 0
          ? [
              "All sign-in methods are explicitly disabled. Preserve that setting. Remove login/signup forms and provider buttons, show an honest sign-in unavailable state where needed, and never enable a fallback provider.",
            ]
          : []),
        "Read the returned files. Import AuthProvider, useAuth and ProtectedRoute from src/integrations/bump-auth/AuthProvider and AuthPage from src/integrations/bump-auth/AuthPage. These are real Bump-managed app accounts, independent of Supabase and Bump workspace membership.",
        "In the React entry point (normally src/main.tsx), render <AuthProvider><App /></AuthProvider> inside any StrictMode. Mount HashRouter inside App. Keep exactly one AuthProvider. It finishes OAuth and restores the Account settings route before the router first reads the URL. Add /auth with AuthPage, synchronize APP_ROUTES, protect only private routes with ProtectedRoute, and add sign-out through useAuth. Preserve public pages. Style AuthPage for this app: wording such as Fan/Crew belongs to the app, not the shared runtime.",
        "Session-aware navigation: use the existing useAuth() user, loading and signOut in shared headers, mobile menus and account CTAs. Signed-out visitors see Sign in/Create account linking to /auth; signed-in users see an account/profile destination and a working Sign out action. Create a real protected account route if needed, and update APP_ROUTES. Adapt Join/Signup CTAs for existing members too. Wait for session restoration before choosing the controls; handle sign-out loading/errors and update the UI after success. Never hardcode Sign in for authenticated users, invent a second local session flag, or clear a valid session to make the login form appear.",
        "AuthPage intentionally redirects an already signed-in user to a safe returnTo route or /. Preserve that behavior. A redirect from /auth back home can mean the visitor is already authenticated; the app must expose their account and sign-out controls rather than leaving a misleading Sign in link.",
        "Provider branding: import BumpLogo from src/integrations/bump-auth/BumpLogo (named export). Every Continue with Bump AI button must display <BumpLogo /> beside its text. Use this official fist geometry, never a star, sparkle, emoji, generic icon or invented logo. It inherits currentColor; size it around 20px with spacing. When AuthPage is preserved, update its Bump AI button to use this component while keeping the app's layout and styling. Keep the visible provider name Bump AI.",
        clientBackupPath
          ? `The maintained client was upgraded. Its previous version is backed up at ${clientBackupPath}. ${providerBackupPath ? `The exact stock AuthProvider was also upgraded and backed up at ${providerBackupPath}.` : 'AuthProvider was preserved.'} AuthPage was preserved; check their imports, then build_project.`
          : "AuthPage reads enabled methods from the backend: email/password forms, Continue with Google and Continue with Bump AI. Keep client.ts unchanged. Existing customized pages are preserved; for a platform runtime upgrade call setup_app_auth with restoreMaintainedClient: true.",
        "Email verification, password recovery and invitations use one-use links or actual numeric codes according to Users settings. Preserve the current client's emailCodeRequired/emailAction handling and configure preserved AuthProvider/AuthPage for new state fields. Bump/social providers use PKCE and exact callbacks. Never forward tokens or persist passwords.",
        "Logout clears this browser's credentials immediately and attempts server revocation once. In a preserved custom AuthProvider, call client.signOut(), immediately setUser(null), then await its {serverRevoked,warning} result and show any warning while still signed out. A lost response must not leave private screens visible or automatically replay logout; never overwrite a newer signed-in user with an older logout warning. A local sign-out is not proof that server revocation succeeded.",
        "AccountSettings is the maintained real email/password settings form. Add it to a protected account route (and APP_ROUTES) when accounts are requested. Email changes require a fresh login/current password and email confirmations; passwords rotate sessions. Preserve loading/error/confirmed-success states and never display a changed email before proof completes.",
        "Sign-in methods belong on the signed-in account screen. For updates use restoreMaintainedClient: true. Adapt preserved custom settings to call client.linkSignInMethod('google'|'bump') for enabled, unlinked providers, show Linked from user.methods and display useAuth().error after a callback. Keep signed-out buttons on signInWith. Linking requires both a recent verified project session and a provider login with the same verified email. The app user ID and private records are retained.",
        "Use Users in Builder to search accounts, view signups, invite or create users, and configure methods. Local email is captured in Users → Development inbox. Production delivery uses Resend. Missing Google credentials must be configured by the platform operator, never pasted in chat or generated source.",
        "App sessions grant access only to their project. Bump AI Database uses these native identities for RLS. Call setup_app_database/apply_app_database_migration for real application data; frontend route guards alone do not secure records. Do not connect Supabase or treat app sessions as platform tokens.",
        "Test in the top-level preview: signup, verification, login, logout, reload, cancellation, and private routes. Check both session states: signed out, Sign in opens /auth; after login and reload, headers/mobile menus/CTAs expose the account and sign-out controls; /auth redirects safely for a member; Sign out restores anonymous controls and protected routes return to /auth. Repeat on the published origin when available because preview and published sessions are origin-specific. Then call build_project. Compilation or anonymous runtime checks alone do not verify authenticated navigation; social provider configuration alone is not proof of a successful Google login. Report any browser checks you could not perform.",
        ...(unavailable.length
          ? [
              `Platform configuration still needed for: ${unavailable.join(", ")}. Report this honestly; their buttons remain hidden until enabled.`,
            ]
          : []),
      ],
    };
  }
}
