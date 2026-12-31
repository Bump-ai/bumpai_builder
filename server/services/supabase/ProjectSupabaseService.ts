import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import { ProjectSupabaseBinding } from '../../models/ProjectSupabaseBinding.mongoose.js';
import { isLocalMode } from '../../local/config.js';
import { localPreviewUrl } from '../../local/contentUrls.js';
import { supabaseBroker } from './SupabaseBrokerClient.js';
import { isPublicSupabaseKey, SupabaseError } from './policy.js';
import { platformAppEmailConfigured } from './SupabaseAuthEmailService.js';
import { getSupabaseAppAuthState, getSupabasePublishedInviteState, verifyPublishedSupabaseBinding } from './SupabaseBuildContract.js';
import { verifyPublishedSupabaseDataBinding } from './SupabaseDataBuildContract.js';
import { projectDatabaseProvider, workspaceSupabaseEnabled } from '../project-database-provider.js';
import { requireSupabaseProjectChoice } from './connector-policy.js';

export interface GenerationSupabaseConfig { projectRef: string; url: string; publishableKey: string }

export async function getGenerationSupabaseConfig(aiProjectId: string): Promise<GenerationSupabaseConfig | null> {
  const project = await ProjectMetadata.findOne({ aiProjectId, status: { $ne: 'deleted' } }).select('_id workspaceId');
  if (!project) return null;
  const binding = await ProjectSupabaseBinding.findOne({ projectId: project._id, workspaceId: project.workspaceId }).select('+publishableKey');
  if (!binding || (binding.local && !isLocalMode())) return null;
  if (!isPublicSupabaseKey(binding.publishableKey)) throw new SupabaseError('The Supabase public key is unavailable. Reconnect this project.');
  return { projectRef: binding.projectRef, url: binding.projectUrl, publishableKey: binding.publishableKey };
}

export function supabaseContext(project: any, userId: string) {
  return { projectId: String(project._id), workspaceId: String(project.workspaceId), userId };
}

export function previewOrigin(projectId: string) {
  if (isLocalMode()) return new URL(localPreviewUrl(projectId)).origin;
  const value = process.env.PREVIEW_DOMAIN || process.env.PUBLISHED_DOMAIN;
  if (!value) throw new SupabaseError('The app preview domain is not configured.');
  const hostname = new URL(value.includes('://') ? value : `https://${value}`).hostname;
  return `https://proj-${projectId}.${hostname}`;
}

export function projectAuthRedirects(project: any, publishedOrigin?: string): string[] {
  const origins = new Set([previewOrigin(String(project._id))]);
  if (project.publishedUrl) origins.add(new URL(project.publishedUrl).origin);
  if (project.customDomain && project.customDomainStatus === 'active') origins.add(`https://${project.customDomain}`);
  if (publishedOrigin) origins.add(publishedOrigin);
  return [...origins].flatMap(origin => ['callback', 'recovery', 'invite'].map(marker => `${origin}/?bump_auth=${marker}`));
}

export interface DomainAuthenticationStatus {
  status: 'not_connected' | 'ready' | 'action_required';
  message?: string;
  code?: string;
}

/** DNS activation is independent of provider availability; failed auth setup is retryable. */
export async function syncSupabaseCustomDomain(project: any): Promise<DomainAuthenticationStatus> {
  try {
    const binding = await ProjectSupabaseBinding.findOne({ projectId: project._id, workspaceId: project.workspaceId });
    if (!binding) return { status: 'not_connected' };
    if (binding.local) return {
      status: 'action_required', code: 'SUPABASE_LOCAL_BINDING',
      message: 'Connect a hosted Supabase project in Authentication before using app sign-in on a custom domain.',
    };
    if (!project.customDomain || project.customDomainStatus !== 'active') return { status: 'not_connected' };
    // A domain was already authorized by the publish-access middleware. Limit
    // this automatic management operation to the project's current binding.
    await supabaseBroker('redirects', {
      ...supabaseContext(project, project.userId), projectRef: binding.projectRef, urls: projectAuthRedirects(project),
    });
    return { status: 'ready' };
  } catch (error) {
    const reauthorize = error instanceof SupabaseError && ['SUPABASE_REAUTHORIZE', 'SUPABASE_PERMISSION_REQUIRED'].includes(error.code);
    return {
      status: 'action_required',
      code: error instanceof SupabaseError ? error.code : 'SUPABASE_UNAVAILABLE',
      message: reauthorize
        ? 'Your domain is connected. Reconnect Supabase in Authentication, then check domain status again to finish setting up sign-in links.'
        : 'Your domain is connected, but sign-in links still need setup. Check status again, or open Authentication and choose Update app URLs.',
    };
  }
}

export async function getLocalSupabasePublicConfig(): Promise<GenerationSupabaseConfig | null> {
  if (!isLocalMode()) return null;
  try {
    const { readLocalSupabaseEnvironment } = await import('../../../scripts/local-supabase.mjs');
    const { BUMP_LOCAL_SUPABASE_URL: url, BUMP_LOCAL_SUPABASE_ANON_KEY: publishableKey } = readLocalSupabaseEnvironment();
    if (url === 'http://127.0.0.1:54321' && isPublicSupabaseKey(publishableKey)) return { projectRef: 'local', url, publishableKey };
  } catch { /* The optional local fixture has not been started. */ }
  return null;
}

export async function localSupabaseAuthSettings() {
  const config = await getLocalSupabasePublicConfig();
  if (!config) throw new SupabaseError('Start the local Supabase service with npm run local:supabase.', 'SUPABASE_LOCAL_NOT_READY', 409);
  const response = await fetch(`${config.url}/auth/v1/settings`, { headers: { apikey: config.publishableKey }, signal: AbortSignal.timeout(5000), redirect: 'error' });
  if (!response.ok) throw new SupabaseError('The local Supabase Auth service is not ready.', 'SUPABASE_LOCAL_NOT_READY', 409);
  const settings = await response.json();
  return { emailEnabled: settings.external?.email === true, signupEnabled: settings.disable_signup !== true,
    emailConfirmationRequired: settings.mailer_autoconfirm !== true, emailDeliveryConfigured: true,
    emailDeliveryManaged: false, redirectUrls: [] as string[] };
}

/**
 * Bump delivers the app's confirmation and recovery mail itself when the
 * platform email provider is available, so signup verification reaches a real
 * inbox in every deployed environment instead of Supabase's team-only sender.
 * A project that already has its own SMTP or hook keeps it, and a failure here
 * never blocks connecting or publishing: the existing readiness checks still
 * report a project with no working email provider.
 */
export async function ensureSupabaseEmailDelivery(project: any, userId: string, projectRef: string) {
  if (!platformAppEmailConfigured()) return null;
  try { return await supabaseBroker('email-delivery', { ...supabaseContext(project, userId), projectRef }); }
  catch { return null; }
}

export async function getSupabaseState(project: any, userId: string, canManage: boolean) {
  const [savedBinding, workspaceAdmin, workspaceEnabled, provider] = await Promise.all([
    ProjectSupabaseBinding.findOne({ projectId: project._id, workspaceId: project.workspaceId }).select('+publishableKey').lean(),
    WorkspaceMember.exists({ workspaceId: project.workspaceId, userId, role: { $in: ['owner', 'admin'] } }),
    workspaceSupabaseEnabled(String(project.workspaceId)),
    projectDatabaseProvider(String(project._id)),
  ]);
  const nativeDatabase = provider === 'bump';
  const binding = nativeDatabase ? null : savedBinding;
  const state: any = {
    workspaceEnabled, nativeDatabase,
    oauthConfigured: false, accountConnected: false, canManage, canAuthorizeAccount: Boolean(workspaceAdmin),
    localAvailable: !nativeDatabase && Boolean(await getLocalSupabasePublicConfig()),
    status: 'disconnected', connection: null, auth: null,
    appAuth: await getSupabaseAppAuthState(project, binding), canConfigureAuth: false,
    userManagement: { available: false, canInvite: false },
    previewUrl: project.hasSuccessfulBuild ? previewOrigin(String(project._id)) : null,
  };
  if (binding && (!binding.local || isLocalMode())) {
    state.connection = { projectRef: binding.projectRef, projectName: binding.projectName,
      organizationName: binding.organizationName, projectUrl: binding.projectUrl,
      dashboardUrl: binding.local ? 'http://127.0.0.1:54323' : `https://supabase.com/dashboard/project/${binding.projectRef}`,
      connectedAt: binding.createdAt.toISOString() };
    state.status = 'connected';
  }
  try {
    const account = await supabaseBroker('status', supabaseContext(project, userId));
    state.oauthConfigured = account.oauthConfigured;
    state.accountConnected = account.accountConnected;
    if (binding?.local && isLocalMode()) state.auth = { ...await localSupabaseAuthSettings(), redirectUrls: projectAuthRedirects(project) };
    else if (state.connection) {
      if (account.status !== 'connected') state.status = 'reauthorize';
      else state.auth = await supabaseBroker('auth', { ...supabaseContext(project, userId), projectRef: binding!.projectRef });
    }
  } catch (error) {
    state.status = error instanceof SupabaseError && error.code === 'SUPABASE_REAUTHORIZE' ? 'reauthorize' : 'unavailable';
  }
  state.canConfigureAuth = Boolean(canManage && state.connection && state.status === 'connected' && state.auth);
  state.userManagement.available = Boolean(canManage && state.connection && state.status === 'connected');
  state.appAuth.inviteReady = Boolean(binding && await getSupabasePublishedInviteState(project, binding));
  const inviteUnavailableReason = !canManage ? 'Only project owners and workspace admins can manage app users.'
    : !state.userManagement.available ? 'Reconnect Supabase to manage app users.'
    : !project.publishedUrl || (project.publishVisibility && project.publishVisibility !== 'public') ? 'Publish this app publicly before inviting users.'
    : !state.appAuth.inviteReady ? 'Update the app’s authentication and publish it before inviting users.'
    : !state.auth?.emailEnabled ? 'Enable email sign-in in Settings before inviting users.'
    : !state.auth?.emailDeliveryConfigured ? 'Set up email delivery before inviting users.'
    : undefined;
  state.userManagement.canInvite = !inviteUnavailableReason;
  if (inviteUnavailableReason) state.userManagement.inviteUnavailableReason = inviteUnavailableReason;
  if (binding?.local) state.authSettingsNote = 'Saving local settings briefly restarts the authentication service. Accounts and data are kept.';
  return state;
}

export async function connectSupabaseProject(project: any, userId: string, ref: string) {
  await requireSupabaseProjectChoice(String(project.workspaceId), String(project._id));
  const existing = await ProjectSupabaseBinding.findOne({ projectId: project._id });
  if (existing && (existing.projectRef !== ref || String(existing.workspaceId) !== String(project.workspaceId))) {
    throw new SupabaseError('Disconnect the existing Supabase project before connecting another.', 'SUPABASE_ALREADY_CONNECTED', 409);
  }
  const selected = await supabaseBroker('project', { ...supabaseContext(project, userId), projectRef: ref });
  await requireSupabaseProjectChoice(String(project.workspaceId), String(project._id), true);
  try {
    await ProjectSupabaseBinding.updateOne({ projectId: project._id, workspaceId: project.workspaceId, projectRef: ref }, { $set: {
      aiProjectId: project.aiProjectId, connectionId: selected.connectionId,
      projectName: selected.name, organizationName: selected.organizationName,
      projectUrl: selected.url, publishableKey: selected.publishableKey, connectedBy: userId, local: false,
    } }, { upsert: true, runValidators: true });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    const winner = await ProjectSupabaseBinding.exists({ projectId: project._id, workspaceId: project.workspaceId, projectRef: ref });
    if (!winner) throw new SupabaseError('This app already has another database connection.', 'SUPABASE_ALREADY_CONNECTED', 409);
  }
}

/** Called before publication, so a new public URL cannot silently break auth. */
export async function prepareSupabasePublication(project: any, publishedOrigin: string, userId: string) {
  const binding = await ProjectSupabaseBinding.findOne({ projectId: project._id, workspaceId: project.workspaceId }).select('+publishableKey');
  if (binding?.local && !isLocalMode()) throw new SupabaseError('A local Supabase project cannot be published to a public environment.', 'SUPABASE_LOCAL_BINDING', 409);
  const data = await verifyPublishedSupabaseDataBinding(project, binding, userId);
  if (!binding) return;
  // A verified data-only build needs its database, not an email provider. An
  // installed Auth integration still follows all existing auth readiness checks.
  if (data.used && !data.authRequired) return;
  if (!data.used && (await getSupabaseAppAuthState(project, binding)).status === 'not_installed') return;
  await verifyPublishedSupabaseBinding(project, binding);
  if (binding.local) {
    if (!isLocalMode()) throw new SupabaseError('A local Supabase project cannot be published to a public environment.', 'SUPABASE_LOCAL_BINDING', 409);
    await localSupabaseAuthSettings();
    return;
  }
  const context = supabaseContext(project, userId);
  const auth = await ensureSupabaseEmailDelivery(project, userId, binding.projectRef)
    ?? await supabaseBroker('auth', { ...context, projectRef: binding.projectRef });
  if (!auth.emailEnabled) throw new SupabaseError('Enable email sign-in in Authentication before publishing this app.', 'SUPABASE_AUTH_DISABLED', 409);
  if (!auth.emailDeliveryConfigured) throw new SupabaseError('Set up email delivery in Supabase before publishing. Confirmation and recovery emails must reach your app users.', 'SUPABASE_EMAIL_SETUP_REQUIRED', 409);
  await supabaseBroker('redirects', { ...context, projectRef: binding.projectRef, urls: projectAuthRedirects(project, publishedOrigin) });
}
