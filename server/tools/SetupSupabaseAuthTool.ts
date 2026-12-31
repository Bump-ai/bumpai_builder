import path from 'node:path';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import { getGenerationSupabaseConfig } from '../services/supabase/ProjectSupabaseService.js';
import { materializeSupabaseAuth, parseSupabaseAuthSetupOptions, SUPABASE_AUTH_SOURCE_ROOT, type SupabaseAuthSetupOptions } from '../services/supabase/auth-template/index.js';
import { databaseActor } from '../services/app-database/service.js';
import { requireSupabaseProjectChoice } from '../services/supabase/connector-policy.js';
import { ensureSupabaseEmailDelivery, projectAuthRedirects, supabaseContext } from '../services/supabase/ProjectSupabaseService.js';
import { supabaseBroker } from '../services/supabase/SupabaseBrokerClient.js';
import { readSupabaseDataRequirements, SUPABASE_DATA_REQUIREMENTS } from '../services/supabase/SupabaseDataSource.js';

export class SetupSupabaseAuthTool {
  name = 'setup_supabase_auth';
  description = 'Install or explicitly upgrade real Supabase app authentication. Keeps existing auth UI. The optional restoreMaintainedClient flag backs up and restores only the maintained client runtime for invitation support. Never accepts credentials or a provider project override.';
  private readonly projectId: string;

  constructor(workingDir: string, private readonly userId?: string) {
    this.projectId = path.basename(workingDir).replace(/^project-/, '');
  }

  toGeminiFunction() {
    return { name: this.name, description: this.description, parameters: { type: 'object', properties: {
      restoreMaintainedClient: { type: 'boolean', description: 'Default false preserves customized client.ts. Set true only for a requested authentication upgrade after inspecting existing imports: back up and restore the maintained client, preserving AuthProvider/AuthPage and other UI. Adapt their imports afterward; do not edit the restored client.' },
    } } };
  }

  async execute(params: SupabaseAuthSetupOptions, options?: { abortSignal?: AbortSignal }) {
    const setup = parseSupabaseAuthSetupOptions(params);
    options?.abortSignal?.throwIfAborted();
    const actor = await databaseActor(this.projectId, this.userId);
    await requireSupabaseProjectChoice(String(actor.project.workspaceId), actor.projectId);
    const config = await getGenerationSupabaseConfig(this.projectId);
    if (!config) {
      return {
        success: false,
        code: 'SUPABASE_CONNECTION_REQUIRED',
        message: 'Connect a project in Connectors → Supabase → Use Supabase, then ask to add authentication again.',
      };
    }
    if (config.projectRef !== 'local') {
      await supabaseBroker('redirects', { ...supabaseContext(actor.project, actor.userId), projectRef: config.projectRef, urls: projectAuthRedirects(actor.project) });
      await ensureSupabaseEmailDelivery(actor.project, actor.userId, config.projectRef);
    }
    const requirements = await readSupabaseDataRequirements(this.projectId, RemoteExecutionService);
    const result = await materializeSupabaseAuth(this.projectId, config, RemoteExecutionService, options?.abortSignal, setup);
    if (requirements && !requirements.authRequired) {
      await RemoteExecutionService.writeFile(this.projectId, SUPABASE_DATA_REQUIREMENTS, `${JSON.stringify({ ...requirements, authRequired: true }, null, 2)}\n`);
    }
    return {
      success: true,
      projectRef: config.projectRef,
      ...result,
      instructions: [
        `Read ${SUPABASE_AUTH_SOURCE_ROOT}/README.md and the returned files before integrating them. AuthProvider, AuthPage, ProtectedRoute and existing UI customizations are preserved.`,
        result.restoredClient
          ? `The maintained client was explicitly restored. Its previous source is backed up at ${result.clientBackupPath}. Adapt custom AuthProvider/AuthPage imports to the restored API; do not copy custom client functions back into client.ts.`
          : 'Customized client.ts is preserved by default. For a requested auth upgrade that needs the maintained runtime, inspect it and call setup_supabase_auth with restoreMaintainedClient: true.',
        `Keep ${SUPABASE_AUTH_SOURCE_ROOT}/client.ts byte-for-byte unchanged after setup. Invitation capability is verified from this maintained runtime. Customize AuthProvider/AuthPage for presentation and UI state instead.`,
        'The supported client exports are supabase, safeReturnPath, authRedirectUrl, initializeAuth, and setRecoveryMode. AuthInitialization exposes session, recovering, and error. Invitations already return recovering: true and require password setup; use shared "Choose your password" UI. Do not add isInvited, setInviteMode, or other exports to client.ts.',
        result.inviteRuntimeReady
          ? 'The source client supports invitations. Build and publish this version before reporting invitations ready; the published artifact must also prove support.'
          : 'The preserved custom client does not prove invitation support. Do not report invitations ready. For this requested upgrade, use the explicit maintained-client restore and then build and publish.',
        "Wrap the app with AuthProvider imported from '@/integrations/supabase/AuthProvider' (or the appropriate relative path); AuthProvider must be OUTSIDE the existing HashRouter so it can process PKCE callbacks first.",
        "Add a real /auth Route using AuthPage from '@/integrations/supabase/AuthPage' and add /auth to APP_ROUTES. Adapt AuthPage styling to the existing design and pass the app name. Keep BuilderPreviewBridge inside HashRouter.",
        'Bump sends this app\'s confirmation and password-reset email, and every message carries both a verification link and a verification code. Show Check your email with the Verification code field, a Verify code action, a note that the email link works in the same browser, and Resend email. Accept 6–10 digits including 8-digit codes, never mark the code field required, and never drop the link route: a project keeping its own email template sends a link with no code. Inspect and align preserved/customized auth pages too; setup does not overwrite them.',
        "Wrap only private routes with ProtectedRoute from '@/integrations/supabase/ProtectedRoute'. Leave public landing pages accessible. Use useAuth() for user and signOut(), with visible sign-out errors.",
        'Do not add a second Supabase client or fake account data. Supabase remains authoritative for passwords and sessions. Never put session tokens in parent-frame messages. Client route guards do not replace database RLS.',
        'Email delivery, confirmation settings, and exact callback allowlists are configured in the Authentication panel/Supabase. For confirmation/recovery, test from the stable top-level test app or published origin. Do not add social login buttons until their provider is configured.',
        'After integrating routes, compile and verify with build_project. Source creation alone does not mean auth is integrated or verified.',
      ],
    };
  }
}
