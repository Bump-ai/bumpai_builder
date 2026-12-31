import { createHash, randomBytes, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { SupabaseConnection, SupabaseOrganizationGrant, SupabaseOAuthRequest, ENCRYPTED_FIELDS } from '../../models/SupabaseConnection.mongoose.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import { checkProjectAccess } from '../../utils/workspaceUtils.js';
import { EnvelopeEncryptionService, credentialAad } from '../credentials/EnvelopeEncryptionService.js';
import { isLocalMode } from '../../local/config.js';
import { mergeAuthRedirects, oauthCallbackUrl, projectRef, publicAuthSettings, selectPublicSupabaseKey, SupabaseError } from './policy.js';
import { ProjectSupabaseBinding } from '../../models/ProjectSupabaseBinding.mongoose.js';
import { parseAuthSettingsPatch, providerAuthSettingsPatch } from './SupabaseAuthSettings.js';
import { invitationEmail, listAppUsers, inviteAppUser, selectAuthAdminKey, setAppUserAccess } from './SupabaseAdminUsers.js';
import { getSupabasePublishedInviteState } from './SupabaseBuildContract.js';
import { platformOrigin, sendEmailHookSecret, sendEmailHookUri } from './SupabaseEmailHook.js';
import { requireSupabaseProjectChoice, requireSupabaseWorkspace } from './connector-policy.js';
import { SupabaseDatabase } from './SupabaseDatabase.js';
import { querySupabaseFunction, supabaseFunctionEpoch, supabaseFunctionRequest } from './SupabaseFunctionData.js';
import type { SupabaseDataSchema } from '../../../src/types/supabase-data.js';

const API = 'https://api.supabase.com/v1';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const env = () => process.env.BUMPAI_ENVIRONMENT || 'dev';
function dataQueryError(code: unknown): SupabaseError | null {
  switch (code) {
    case '23503': return new SupabaseError('The selected app user no longer exists. Choose an existing app user.', 'SUPABASE_INVALID_DATA', 400);
    case '23505': return new SupabaseError('A record with these unique values already exists.', 'SUPABASE_DATA_CONFLICT', 409);
    case '23502': return new SupabaseError('A required field is missing.', 'SUPABASE_INVALID_DATA', 400);
    case '22P02': case '22007': case '22008': case '22003': return new SupabaseError('A field value has an invalid type or is outside its supported range.', 'SUPABASE_INVALID_DATA', 400);
    case 'P0001': return new SupabaseError('The table changed while it was being updated. Refresh Data and review its schema before retrying.', 'SUPABASE_DATA_POLICY_CHANGED', 409);
    case '57014': case '55P03': return new SupabaseError('The database is busy. Wait a moment and retry.', 'SUPABASE_DATA_BUSY', 503);
    default: return null;
  }
}
const aad = (workspaceId: string, id: string, purpose = 'supabase-oauth') => credentialAad({
  environment: env(), userId: `workspace:${workspaceId}`, credentialId: id, provider: purpose,
});

export interface SupabaseRequestContext { workspaceId: string; projectId: string; userId: string }
type SupabaseWorkspaceContext = Pick<SupabaseRequestContext, 'workspaceId' | 'userId'> & { projectId?: string };

export class SupabaseManagementService {
  private encryption = new EnvelopeEncryptionService();

  configured() {
    return Boolean(process.env.SUPABASE_OAUTH_CLIENT_ID?.trim() && process.env.SUPABASE_OAUTH_CLIENT_SECRET?.trim());
  }

  private callback() {
    if (isLocalMode()) return oauthCallbackUrl();
    return `${platformOrigin()}/api/integrations/supabase/callback`;
  }

  /** Bump's own Send Email hook address for this app, when one can be built. */
  private hookUri(context: SupabaseRequestContext): string | undefined {
    try { return sendEmailHookUri(context.projectId); }
    catch { return undefined; }
  }

  async authorizeContext(context: SupabaseRequestContext, manage = false) {
    const project = await ProjectMetadata.findOne({ _id: context.projectId, workspaceId: context.workspaceId, status: { $ne: 'deleted' } });
    const access = await checkProjectAccess(project, context.userId);
    if (!access.hasAccess || (manage && !['owner', 'admin'].includes(access.role))) {
      throw new SupabaseError('You do not have permission to manage this connection.', 'SUPABASE_FORBIDDEN', 403);
    }
    return project;
  }

  async status(context: SupabaseRequestContext) {
    const [grants, legacy, binding] = await Promise.all([
      SupabaseOrganizationGrant.find({ workspaceId: context.workspaceId }).select('status').lean(),
      SupabaseConnection.findOne({ workspaceId: context.workspaceId }).select('status').lean(),
      ProjectSupabaseBinding.findOne({ workspaceId: context.workspaceId, projectId: context.projectId }).select('connectionId local').lean(),
    ]);
    const connections = legacy ? [...grants, legacy] : grants;
    const active = connections.some(item => item.status === 'connected');
    const bindingStatus = binding?.connectionId
      ? connections.find(item => String(item._id) === String(binding.connectionId))?.status ?? 'reauthorize'
      : undefined;
    return { oauthConfigured: this.configured(), accountConnected: active,
      status: bindingStatus ?? (active ? 'connected' : connections.length ? 'reauthorize' : 'disconnected') };
  }

  async workspaceOrganizations(context: SupabaseWorkspaceContext) {
    await this.authorizeWorkspace(context);
    await requireSupabaseWorkspace(context.workspaceId);
    const grants = await SupabaseOrganizationGrant.find({ workspaceId: context.workspaceId, status: 'connected' }).select('organizationId organizationName').lean();
    return { oauthConfigured: this.configured(), organizations: grants.map(grant => ({ id: grant.organizationId, name: grant.organizationName })) };
  }

  async workspaceProjects(context: SupabaseWorkspaceContext) {
    await this.authorizeWorkspace(context);
    await requireSupabaseWorkspace(context.workspaceId);
    return this.projects(context);
  }

  async authorize(context: SupabaseWorkspaceContext, redirectUri: string) {
    await this.authorizeWorkspace(context);
    if (context.projectId) await requireSupabaseProjectChoice(context.workspaceId, context.projectId);
    else await requireSupabaseWorkspace(context.workspaceId);
    if (!this.configured()) throw new SupabaseError('Supabase account connection is not configured yet.', 'SUPABASE_NOT_CONFIGURED');
    if (redirectUri !== this.callback()) throw new SupabaseError('Invalid OAuth callback.', 'SUPABASE_INVALID_CALLBACK', 400);
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    const id = new mongoose.Types.ObjectId();
    const encrypted = await this.encryption.encrypt(verifier, aad(context.workspaceId, String(id), 'supabase-oauth-request'));
    await SupabaseOAuthRequest.create({ _id: id, ...context, stateHash: hash(state), redirectUri, ...encrypted, expiresAt: new Date(Date.now() + 10 * 60_000) });
    const url = new URL(`${API}/oauth/authorize`);
    url.search = new URLSearchParams({ client_id: process.env.SUPABASE_OAUTH_CLIENT_ID!, response_type: 'code',
      redirect_uri: redirectUri, state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }).toString();
    return { state, authorizationUrl: url.toString() };
  }

  private async authorizeWorkspace(context: SupabaseWorkspaceContext) {
    const membership = await WorkspaceMember.findOne({ workspaceId: context.workspaceId, userId: context.userId, role: { $in: ['owner', 'admin'] } }).select('_id').lean();
    if (!membership) throw new SupabaseError('Ask a workspace owner or admin to connect the Supabase account.', 'SUPABASE_WORKSPACE_ADMIN_REQUIRED', 403);
  }

  private async tokenRequest(params: Record<string, string>) {
    const response = await fetch(`${API}/oauth/token`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${Buffer.from(`${process.env.SUPABASE_OAUTH_CLIENT_ID}:${process.env.SUPABASE_OAUTH_CLIENT_SECRET}`).toString('base64')}` },
      body: new URLSearchParams(params),
    });
    if (!response.ok) {
      if (response.status === 400 || response.status === 401) throw new SupabaseError('Reconnect your Supabase account to continue.', 'SUPABASE_REAUTHORIZE', 409);
      throw new SupabaseError('Supabase authorization is temporarily unavailable. Try again shortly.');
    }
    const value = await response.json() as Record<string, unknown>;
    if (typeof value.access_token !== 'string' || !value.access_token || typeof value.refresh_token !== 'string' || !value.refresh_token ||
        typeof value.expires_in !== 'number' || !Number.isFinite(value.expires_in) || value.expires_in <= 0) {
      throw new SupabaseError('Supabase returned an invalid authorization response.');
    }
    return { accessToken: value.access_token, refreshToken: value.refresh_token, expiresAt: new Date(Date.now() + Number(value.expires_in) * 1000) };
  }

  async complete(state: string, code?: string) {
    const pending = await SupabaseOAuthRequest.findOneAndDelete({ stateHash: hash(state), expiresAt: { $gt: new Date() } }).select(ENCRYPTED_FIELDS);
    if (!pending) throw new SupabaseError('This connection request expired. Start again in Bump.', 'SUPABASE_OAUTH_EXPIRED', 400);
    const context = { projectId: pending.projectId ? String(pending.projectId) : undefined, workspaceId: String(pending.workspaceId), userId: pending.userId };
    if (context.projectId) await this.authorizeContext({ ...context, projectId: context.projectId }, true);
    await this.authorizeWorkspace(context);
    const checkTarget = () => context.projectId ? requireSupabaseProjectChoice(context.workspaceId, context.projectId) : requireSupabaseWorkspace(context.workspaceId);
    const target = context.projectId ? { projectId: context.projectId } : { workspaceId: context.workspaceId };
    if (!code) return { ...target, connected: false };
    await checkTarget();
    const verifier = await this.encryption.decrypt(pending, aad(context.workspaceId, String(pending._id), 'supabase-oauth-request'));
    const tokens = await this.tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: pending.redirectUri, code_verifier: verifier });
    const organizations = await this.providerRequest(tokens.accessToken, '/organizations');
    if (!Array.isArray(organizations) || organizations.length !== 1 ||
        typeof organizations[0]?.name !== 'string' || typeof organizations[0]?.slug !== 'string' ||
        !/^[a-z0-9-]+$/.test(organizations[0].slug)) {
      throw new SupabaseError('Supabase did not return a single authorized organization. Start the connection again.');
    }
    const { slug: organizationId, name: organizationName } = organizations[0];
    const identity = { workspaceId: pending.workspaceId, organizationId };
    await SupabaseOrganizationGrant.init();
    for (let attempt = 0; attempt < 2; attempt++) {
      const existing = await SupabaseOrganizationGrant.findOne(identity).select('_id').lean();
      const id = existing?._id ?? new mongoose.Types.ObjectId();
      const encrypted = await this.encryption.encrypt(JSON.stringify(tokens), aad(context.workspaceId, String(id)));
      await checkTarget();
      await this.authorizeWorkspace(context);
      const values = { ...encrypted, organizationName, expiresAt: tokens.expiresAt, connectedBy: pending.userId, status: 'connected' };
      if (existing) {
        await SupabaseOrganizationGrant.updateOne({ _id: id }, { $set: values, $unset: { refreshLockId: '', refreshLockUntil: '' } });
        return { ...target, connected: true };
      }
      try {
        await SupabaseOrganizationGrant.create({ _id: id, ...identity, ...values });
        return { ...target, connected: true };
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
      }
    }
    throw new SupabaseError('Supabase authorization changed concurrently. Try again.');
  }

  private async accessToken(workspaceId: string, connectionId: string): Promise<string> {
    const filter = { workspaceId, _id: connectionId };
    const model = await SupabaseOrganizationGrant.exists(filter) ? SupabaseOrganizationGrant : SupabaseConnection;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const record = await model.findOne(filter).select(ENCRYPTED_FIELDS);
      if (!record || record.status !== 'connected') throw new SupabaseError('Reconnect Supabase to continue.', 'SUPABASE_REAUTHORIZE', 409);
      if (record.expiresAt.getTime() > Date.now() + 60_000) {
        return JSON.parse(await this.encryption.decrypt(record, aad(workspaceId, String(record._id)))).accessToken;
      }
      const lockId = randomUUID();
      const locked = await model.findOneAndUpdate({ _id: record._id, updatedAt: record.updatedAt,
        $or: [{ refreshLockUntil: { $exists: false } }, { refreshLockUntil: { $lt: new Date() } }] },
      { $set: { refreshLockId: lockId, refreshLockUntil: new Date(Date.now() + 30_000) } }, { new: true }).select(ENCRYPTED_FIELDS);
      if (!locked) { await new Promise(resolve => setTimeout(resolve, 150)); continue; }
      try {
        const old = JSON.parse(await this.encryption.decrypt(locked, aad(workspaceId, String(locked._id))));
        const tokens = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: old.refreshToken });
        const encrypted = await this.encryption.encrypt(JSON.stringify(tokens), aad(workspaceId, String(locked._id)));
        const updated = await model.updateOne({ _id: locked._id, refreshLockId: lockId }, {
          $set: { ...encrypted, expiresAt: tokens.expiresAt }, $unset: { refreshLockId: '', refreshLockUntil: '' },
        });
        if (updated.modifiedCount) return tokens.accessToken;
      } catch (error) {
        if (error instanceof SupabaseError && error.code === 'SUPABASE_REAUTHORIZE') {
          await model.updateOne({ _id: locked._id, refreshLockId: lockId }, { $set: { status: 'reauthorize' } });
        }
        throw error;
      } finally {
        await model.updateOne({ _id: locked._id, refreshLockId: lockId }, { $unset: { refreshLockId: '', refreshLockUntil: '' } });
      }
    }
    throw new SupabaseError('Supabase authorization is refreshing. Try again shortly.');
  }

  private async request(context: SupabaseRequestContext, path: string, method = 'GET', body?: unknown, beforeSend?: () => Promise<void>): Promise<any> {
    const ref = path.match(/^\/projects\/([a-z0-9]+)\//)?.[1];
    if (!ref) throw new SupabaseError('Invalid project request.');
    const binding = await this.currentBinding(context, ref);
    const legacy = binding.connectionId ? null : await SupabaseConnection.findOne({ workspaceId: context.workspaceId }).select('_id').lean();
    const connection = binding.connectionId ?? legacy?._id;
    if (!connection) throw new SupabaseError('Reconnect Supabase to continue.', 'SUPABASE_REAUTHORIZE', 409);
    const token = await this.accessToken(context.workspaceId, String(connection));
    if (method !== 'GET' && !path.endsWith('/read-only')) await requireSupabaseWorkspace(context.workspaceId);
    await beforeSend?.();
    return this.providerRequest(token, path, method, body);
  }

  private async providerRequest(token: string, path: string, method = 'GET', body?: unknown): Promise<any> {
    const response = await fetch(`${API}${path}`, { method, redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) {
      if (response.status === 401) throw new SupabaseError('Reconnect your Supabase account to continue.', 'SUPABASE_REAUTHORIZE', 409);
      if (response.status === 403) throw new SupabaseError('Your Supabase connection needs permission for this project. Reconnect with the required permissions.', 'SUPABASE_PERMISSION_REQUIRED', 403);
      if (response.status === 429) throw new SupabaseError('Supabase is limiting requests. Try again shortly.', 'SUPABASE_RATE_LIMITED', 429);
      if (path.includes('/database/query')) {
        const error = await response.json().catch(() => null);
        const safe = dataQueryError(error?.code);
        if (safe) throw safe;
      }
      throw new SupabaseError('Supabase could not complete this request. Check the project status and try again.');
    }
    return response.json();
  }

  async projects(context: SupabaseWorkspaceContext) {
    const catalog = await this.projectCatalog(context.workspaceId);
    return { organizations: catalog.organizations, projects: catalog.projects.map(({ connectionId, ...item }) => item) };
  }

  private async projectCatalog(workspaceId: string) {
    const [grants, legacy] = await Promise.all([
      SupabaseOrganizationGrant.find({ workspaceId, status: 'connected' }).select('organizationId organizationName').lean(),
      SupabaseConnection.findOne({ workspaceId, status: 'connected' }).select('_id').lean(),
    ]);
    const catalog = await Promise.allSettled([...grants, ...(legacy ? [legacy] : [])].map(async grant => {
      const connectionId = String(grant._id);
      const token = await this.accessToken(workspaceId, connectionId);
      const [rawOrgs, rawProjects] = await Promise.all([
        this.providerRequest(token, '/organizations'),
        this.providerRequest(token, '/projects'),
      ]);
      if (!Array.isArray(rawOrgs) || !Array.isArray(rawProjects)) throw new SupabaseError('Supabase returned an invalid project list.');
      const permitted = rawOrgs.filter(org => typeof org.slug === 'string' && /^[a-z0-9-]+$/.test(org.slug) &&
        typeof org.name === 'string' && (!grant.organizationId || org.slug === grant.organizationId));
      const organizations = permitted.map(org => ({ id: org.slug as string, name: org.name as string }));
      const projects = rawProjects.flatMap(project => {
        const org = permitted.find(item => item.slug === project.organization_slug || item.slug === project.organization_id || item.id === project.organization_id);
        const id = project.ref || project.id;
        if (!org || typeof id !== 'string' || !/^[a-z0-9]{20}$/.test(id) || typeof project.name !== 'string') return [];
        return [{ id, name: project.name as string, organizationId: org.slug as string, organizationName: org.name as string,
          region: typeof project.region === 'string' ? project.region : '', status: String(project.status ?? ''), connectionId }];
      });
      return { organizations, projects };
    }));
    const available = catalog.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    if (catalog.length && !available.length && catalog[0].status === 'rejected') throw catalog[0].reason;
    const unique = <T extends { id: string }>(items: T[]) => [...new Map(items.reverse().map(item => [item.id, item])).values()];
    return {
      organizations: unique(available.flatMap(item => item.organizations)),
      projects: unique(available.flatMap(item => item.projects)),
    };
  }

  async project(context: SupabaseRequestContext, ref: string) {
    projectRef(ref);
    const { projects } = await this.projectCatalog(context.workspaceId);
    const project = projects.find((item: any) => item.id === ref);
    if (!project) throw new SupabaseError('This project is not available to your Supabase connection.', 'SUPABASE_PROJECT_NOT_FOUND', 404);
    if (project.status !== 'ACTIVE_HEALTHY') throw new SupabaseError('Wait for this Supabase project to become healthy before connecting.', 'SUPABASE_PROJECT_NOT_READY', 409);
    const token = await this.accessToken(context.workspaceId, project.connectionId);
    const keys = await this.providerRequest(token, `/projects/${ref}/api-keys?reveal=false`);
    return { ...project, url: `https://${ref}.supabase.co`, publishableKey: selectPublicSupabaseKey(keys) };
  }

  async auth(context: SupabaseRequestContext, ref: string) {
    return publicAuthSettings(await this.request(context, `/projects/${projectRef(ref)}/config/auth`), this.hookUri(context));
  }

  /**
   * Point the project's Send Email hook at Bump so signup confirmation and
   * password recovery reach real inboxes instead of Supabase's built-in sender,
   * which only delivers to organization team members. A project that already
   * has its own SMTP or its own hook keeps the delivery its owner configured.
   * The patch is rewritten each time so a rotated platform secret self-heals.
   */
  async emailDelivery(context: SupabaseRequestContext, ref: string) {
    const path = `/projects/${projectRef(ref)}/config/auth`;
    const config = await this.request(context, path);
    const uri = sendEmailHookUri(context.projectId);
    // Supabase only accepts an HTTPS hook, and local development deliberately
    // keeps capturing its mail in the local inbox.
    if (!uri.startsWith('https://')) return publicAuthSettings(config, uri);
    const ownSmtp = Boolean(config.smtp_host && config.smtp_admin_email);
    const foreignHook = config.hook_send_email_enabled === true && config.hook_send_email_uri !== uri;
    if (ownSmtp || foreignHook) return publicAuthSettings(config, uri);
    await this.request(context, path, 'PATCH', {
      hook_send_email_enabled: true,
      hook_send_email_uri: uri,
      hook_send_email_secrets: sendEmailHookSecret(context.projectId),
    });
    return this.auth(context, ref);
  }

  async updateAuthSettings(context: SupabaseRequestContext, ref: string, input: unknown) {
    const settings = parseAuthSettingsPatch(input);
    const binding = await ProjectSupabaseBinding.findOne({ projectId: context.projectId, workspaceId: context.workspaceId, projectRef: ref });
    if (!binding) throw new SupabaseError('Connect this Supabase project before changing its settings.', 'SUPABASE_NOT_CONNECTED', 409);
    if (binding.local) {
      if (!isLocalMode() || ref !== 'local') throw new SupabaseError('A local connection is unavailable here.', 'SUPABASE_NOT_CONNECTED', 409);
      // This module exists only in the local checkout and is never used by GCP.
      const { configureLocalSupabaseAuth } = await import('../../../scripts/local-supabase.mjs');
      await configureLocalSupabaseAuth(settings);
      return;
    }
    await this.request(context, `/projects/${projectRef(ref)}/config/auth`, 'PATCH', providerAuthSettingsPatch(settings));
  }

  private async currentBinding(context: SupabaseRequestContext, ref: string) {
    if (ref !== 'local') projectRef(ref);
    const binding = await ProjectSupabaseBinding.findOne({ projectId: context.projectId, workspaceId: context.workspaceId, projectRef: ref }).select('+publishableKey');
    if (!binding || (binding.local && (!isLocalMode() || ref !== 'local')) || (!binding.local && ref === 'local')) {
      throw new SupabaseError('Connect this Supabase project before managing its users.', 'SUPABASE_NOT_CONNECTED', 409);
    }
    return binding;
  }

  private async adminConnection(context: SupabaseRequestContext, binding: any) {
    if (binding.local) {
      const { readLocalSupabaseEnvironment } = await import('../../../scripts/local-supabase.mjs');
      const local = readLocalSupabaseEnvironment();
      return { url: 'http://127.0.0.1:54321', key: selectAuthAdminKey([{ name: 'service_role', api_key: local.BUMP_LOCAL_SUPABASE_SERVICE_ROLE_KEY }]) };
    }
    const ref = projectRef(binding.projectRef);
    // Privileged project keys exist only for this broker request. They are not
    // persisted, returned to Main, or passed to a model, runner or browser.
    const keys = await this.request(context, `/projects/${ref}/api-keys?reveal=true`);
    return { url: `https://${ref}.supabase.co`, key: selectAuthAdminKey(keys) };
  }

  async users(context: SupabaseRequestContext, ref: string, page: unknown) {
    const binding = await this.currentBinding(context, ref);
    return listAppUsers(await this.adminConnection(context, binding), page);
  }

  async functionData(context: SupabaseRequestContext, input: Record<string, unknown>) {
    const ref = String(input.projectRef);
    const bound = async () => {
      const binding = await this.currentBinding(context, ref);
      if (supabaseFunctionEpoch(binding) !== input.authEpoch) {
        throw new SupabaseError('The project connection changed during this invocation.', 'SUPABASE_FUNCTION_BACKEND_CHANGED', 409);
      }
      return binding;
    };
    const service = input.service === true;
    const token = input.token;
    if (typeof input.service !== 'boolean' ||
      (token !== undefined && (service || typeof token !== 'string' || token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)))) {
      throw new SupabaseError('Invalid Function data credentials.', 'SUPABASE_INVALID_REQUEST', 400);
    }
    await bound();
    const schema = await this.data(context, ref, 'data-schema', {}) as SupabaseDataSchema;
    const request = supabaseFunctionRequest(schema, input.query, service);
    const binding = await bound();
    const connection = service
      ? await this.adminConnection(context, binding)
      : { url: binding.local ? 'http://127.0.0.1:54321' : `https://${projectRef(ref)}.supabase.co`, key: binding.publishableKey, token };
    await requireSupabaseWorkspace(context.workspaceId);
    await bound();
    return querySupabaseFunction(connection, request);
  }

  /** Only this broker creates database queries or handles management credentials. */
  async data(context: SupabaseRequestContext, ref: string, operation: string, input: Record<string, unknown>) {
    const binding = await this.currentBinding(context, ref);
    const importing = operation === 'data-import-examples';
    const importGrant = importing ? await import('./SupabaseExampleImportGrant.js') : undefined;
    const verifyImport = async () => {
      if (!importGrant) return;
      await this.authorizeContext(context, true);
      await importGrant.assertSupabaseExampleGrantActive(context, await this.currentBinding(context, ref), input.capability);
    };
    await verifyImport();
    const database = new SupabaseDatabase({
      projectId: context.projectId,
      query: async (query, parameters = [], readOnly = false) => {
        await verifyImport();
        if (binding.local) {
          const { localSupabaseDatabaseQuery } = await import('../../../scripts/local-supabase-database.mjs');
          await verifyImport();
          try { return await localSupabaseDatabaseQuery(query, parameters, readOnly); }
          catch (error) {
            const safe = dataQueryError(error && typeof error === 'object' && 'code' in error ? error.code : null);
            throw safe || new SupabaseError('The local database is unavailable. Run npm run local:supabase, then refresh Data.', 'SUPABASE_DATA_UNAVAILABLE');
          }
        }
        const path = `/projects/${projectRef(binding.projectRef)}/database/query${readOnly ? '/read-only' : ''}`;
        const result = await this.request(context, path, 'POST', { query, parameters }, importing ? verifyImport : undefined);
        if (!Array.isArray(result)) throw new SupabaseError('Supabase returned an invalid database response.', 'SUPABASE_DATA_UNAVAILABLE');
        return result;
      },
    });
    switch (operation) {
      case 'security-catalog': return database.securityCatalog();
      case 'user-signups': return database.signupCounts(input.days);
      case 'data-schema': return database.schema();
      case 'data-create-table': return database.createTable(input.definition);
      case 'data-add-columns': return database.addColumns(input.table, input.columns);
      case 'data-rows': return database.rows(input.table, input.page);
      case 'data-insert-row': return database.insertRow(input.table, input.values);
      case 'data-update-row': return database.updateRow(input.table, input.rowId, input.values);
      case 'data-delete-row': return database.deleteRow(input.table, input.rowId);
      case 'data-import-examples': {
        const { parseSupabaseExampleImport } = await import('./SupabaseExampleImport.js');
        const selected = parseSupabaseExampleImport(input.examples);
        const reserved = await importGrant!.reserveSupabaseExampleImport(context, binding, input.capability, selected);
        if (reserved.previous) return reserved.previous;
        const result = await database.importExamples(selected);
        await importGrant!.finishSupabaseExampleImport(input.capability as import('./SupabaseExampleImport.js').SupabaseExampleImportCapability, reserved.digest, result);
        return result;
      }
      default: throw new SupabaseError('Unknown database operation.', 'SUPABASE_INVALID_REQUEST', 400);
    }
  }

  async userAccess(context: SupabaseRequestContext, ref: string, userId: unknown, suspended: unknown) {
    const binding = await this.currentBinding(context, ref);
    return setAppUserAccess(await this.adminConnection(context, binding), userId, suspended);
  }

  async inviteUser(context: SupabaseRequestContext, ref: string, email: unknown) {
    const recipient = invitationEmail(email);
    const project = await this.authorizeContext(context, true);
    const binding = await this.currentBinding(context, ref);
    if (!project?.publishedUrl || (project.publishVisibility && project.publishVisibility !== 'public')) {
      throw new SupabaseError('Publish this app publicly before inviting users.', 'SUPABASE_INVITE_PUBLISH_REQUIRED', 409);
    }
    if (!await getSupabasePublishedInviteState(project, binding)) {
      throw new SupabaseError('Update the app’s authentication and publish it before inviting users.', 'SUPABASE_INVITE_REBUILD_REQUIRED', 409);
    }
    const origin = new URL(project.publishedUrl).origin;
    const redirectUrl = `${origin}/?bump_auth=invite`;
    // Validate even local callbacks before any email can be sent.
    mergeAuthRedirects('', [redirectUrl]);
    if (!binding.local) {
      const settings = await this.auth(context, ref);
      if (!settings.emailEnabled || !settings.emailDeliveryConfigured) {
        throw new SupabaseError('Enable email sign-in and set up email delivery before inviting users.', 'SUPABASE_EMAIL_SETUP_REQUIRED', 409);
      }
      await this.redirects(context, ref, [redirectUrl]);
    }
    const connection = await this.adminConnection(context, binding);
    if (binding.local) {
      const response = await fetch(`${connection.url}/auth/v1/settings`, { headers: { apikey: connection.key }, redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok || (await response.json()).external?.email !== true) {
        throw new SupabaseError('Enable email sign-in before inviting users.', 'SUPABASE_AUTH_DISABLED', 409);
      }
    }
    return inviteAppUser(connection, recipient, redirectUrl);
  }

  async redirects(context: SupabaseRequestContext, ref: string, urls: string[]) {
    const path = `/projects/${projectRef(ref)}/config/auth`;
    const config = await this.request(context, path);
    const merged = mergeAuthRedirects(config.uri_allow_list, urls);
    if (merged !== config.uri_allow_list) await this.request(context, path, 'PATCH', { uri_allow_list: merged });
    return this.auth(context, ref);
  }
}
