// File: server/services/RemoteExecutionService.ts
import axios from 'axios';
import { randomUUID } from 'node:crypto';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { viteServerManager } from './vite/ViteServerManager.js';
import { runnerIdentityService } from './runners/RunnerIdentityService.js';
import { acquireRunnerHeavyWorkLease, withRunnerHeavyWorkLease } from './runners/RunnerPresenceService.js';
import { isLocalMode } from '../local/config.js';
import { localRunnerRuntime } from '../local/runnerRuntime.js';
import type {DatabaseUiContract} from './app-database/ui-contract.js';

export function isHeavyRunnerCommand(command: string): boolean {
  return /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|update|rebuild|run\s+(?:build|test)|build|test)\b|\b(?:npx\s+)?(?:playwright|tsc|vite\s+build)\b/i.test(command);
}

interface ExecResult {
  success: boolean;
  stdout: string;
  stderr: string;
  exitCode?: number;
}

export interface LiveProjectCheck {
  success: boolean;
  revision?: string;
  buildInputs?: string;
  fullBuildRequired?: boolean;
  unavailable?: boolean;
  errors: string[];
}

export class RemoteExecutionService {
  private static IS_CLOUD = process.env.NODE_ENV === 'production';

  private static async getAgentUrl(projectId: string): Promise<string> {
    if (this.IS_CLOUD) {
      const project = await ProjectMetadata.findOne({ aiProjectId: projectId }).select('activeVitePodId');
      if (project && project.activeVitePodId) {
          return `http://pw-vite-${project.activeVitePodId.toLowerCase()}.default.svc.cluster.local`;
      }
      return `http://proj-${projectId.toLowerCase()}.default.svc.cluster.local`;
    } else {
      const url = viteServerManager.getProjectUrl(projectId); 
      if (url) return url;
      throw new Error(`[RemoteExecution] Project ${projectId} is not running locally.`);
    }
  }

  private static async getSecret(projectId: string): Promise<string> {
    const project = await ProjectMetadata.findOne({ aiProjectId: projectId })
      .select('+agentSecret')
      .lean();

    if (!project || !project.agentSecret) {
      console.error(`[RemoteExecution] Secret lookup failed. Input ID: ${projectId}`);
      throw new Error(`Security violation: No agent secret found for project ${projectId}`);
    }
    return project.agentSecret;
  }

  static async getControlIdentity(projectId: string): Promise<{
    baseUrl: string;
    headers: Record<string, string>;
    runnerId?: string;
    leaseVersion?: number;
    publicUrl?: string;
  }> {
    if (isLocalMode()) return localRunnerRuntime.getControlIdentity(projectId);
    if (process.env.RUNNER_POOL_V2 === 'true') {
      return runnerIdentityService.getForProject(projectId);
    }
    return {
      baseUrl: await this.getAgentUrl(projectId),
      headers: { 'x-agent-secret': await this.getSecret(projectId) }
    };
  }

  private static async request<T>(projectId: string, endpoint: string, payload: any = {}, retryCount = 0, signal?: AbortSignal): Promise<T> {
    try {
      signal?.throwIfAborted();
      const identity = await this.getControlIdentity(projectId);
      const url = `${identity.baseUrl}/_agent/${endpoint}`;

      // 60s timeout
      const response = await axios.post(url, payload, {
        headers: {
          ...identity.headers,
          'Content-Type': 'application/json'
        },
        timeout: endpoint === 'build/verify' ? 330000 : endpoint==='build/diagnose'&&payload.uiTests?120000:60000,
        signal,
        ...(endpoint === 'preview/inspect' ? { maxContentLength: 420_000 } : {}),
      });

      return response.data;

    } catch (error: any) {
      if (signal?.aborted) throw new Error('AbortError');
      const status = error.response?.status || error.code || 'unavailable';
      const isNetworkError = ['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'].includes(error.code) ||
        [502, 503, 504].includes(error.response?.status);

      if (endpoint === 'preview/inspect') throw new Error('Could not capture this route. Check that the preview is running and the page is visible.');
      if (isNetworkError && (isLocalMode() || process.env.RUNNER_POOL_V2 === 'true') && retryCount < 3) {
        const delayMs = 500 * (2 ** retryCount);
        console.warn(`[RemoteExecution] Runner V2 ${endpoint} transient failure (${status}); retry ${retryCount + 1}/3 in ${delayMs}ms.`);
        await new Promise(resolve => setTimeout(resolve, delayMs));
        return this.request<T>(projectId, endpoint, payload, retryCount + 1, signal);
      }
      
      if (isNetworkError && retryCount < 1 && !isLocalMode() && process.env.RUNNER_POOL_V2 !== 'true') {
        console.log(`[RemoteExecution] 💤 Pod for ${projectId} sleeping. Waking...`);
        // Trigger wakeup via manager (dummy call)
        await viteServerManager.startServer(
            'placeholder', projectId, 'system-wakeup', { silent: true }
        );
        await new Promise(resolve => setTimeout(resolve, 3000));
        return this.request<T>(projectId, endpoint, payload, retryCount + 1, signal);
      }

      const remoteErrors = Array.isArray(error.response?.data?.errors)
        ? error.response.data.errors.filter((value: unknown): value is string => typeof value === 'string' && value.trim().length > 0)
        : [];
      const detail = remoteErrors.length > 0 ? `: ${remoteErrors.join('; ')}` : '';
      throw new Error(`Remote operation failed (${endpoint}, ${status})${detail}`);
    }
  }

  // --- METHODS ---

  // ✅ REMOVED: cloneMobileTemplate (Logic moved to MobileServerManager)

  static async writeFile(projectId: string, relativePath: string, content: string): Promise<void> {
    await this.request(projectId, 'fs/write', { path: relativePath, content });
  }

  /** An old runner may not implement batching. Source edits must still work. */
  static async beginPreviewBatch(projectId: string): Promise<() => Promise<void>> {
    const id = randomUUID();
    let identity: { baseUrl: string; headers: Record<string, string> } | undefined;
    const send = (action: 'begin' | 'end') => {
      if (!identity) throw new Error('Runner identity unavailable');
      return axios.post(`${identity.baseUrl}/_agent/preview/batch`, { action, id }, {
        headers: identity.headers, timeout: 5000,
      });
    };
    try {
      identity = await this.getControlIdentity(projectId);
      await send('begin');
    }
    catch {
      // End even after an ambiguous response: the begin may have reached Vite.
      if (identity) await send('end').catch(() => {});
      console.warn('[RemoteExecution] Preview batching unavailable; using ordinary Vite updates.');
      return async () => {};
    }
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      // Cleanup deliberately ignores the cancelled generation signal.
      await send('end').catch(() => console.warn('[RemoteExecution] Preview batch release will recover at its deadline.'));
    };
  }

  static async sourceState(projectId: string): Promise<{ revision: string; buildInputs: string }> {
    return this.request(projectId, 'source/state');
  }

  static async checkLiveProject(projectId: string, signal?: AbortSignal): Promise<LiveProjectCheck> {
    return this.request(projectId, 'build/live', {}, 0, signal);
  }

  static async writeBase64File(projectId: string, relativePath: string, content: string): Promise<void> {
    await this.request(projectId, 'fs/write-base64', { path: relativePath, content });
  }

  static async listFiles(projectId: string, relativePath: string = '.', recursive = false): Promise<string[]> {
    const res = await this.request<{ files: string[] }>(projectId, 'fs/list', { path: relativePath, recursive });
    return res.files;
  }

  static async getFileTree(projectId: string, relativePath: string = '.'): Promise<any[]> {
    const res = await this.request<{ files: any[] }>(projectId, 'fs/tree', { path: relativePath });
    return res.files;
  }

  static async readFile(projectId: string, relativePath: string, encoding: 'utf-8' | 'base64' = 'utf-8'): Promise<string> {
    const res = await this.request<{ content: string }>(projectId, 'fs/read', { path: relativePath, encoding });
    return res.content;
  }

  static async exec(projectId: string, command: string, signal?: AbortSignal): Promise<ExecResult> {
    if (process.env.RUNNER_POOL_V2 !== 'true' || !isHeavyRunnerCommand(command)) {
      return await this.request<ExecResult>(projectId, 'exec', { command }, 0, signal);
    }
    const lease = await acquireRunnerHeavyWorkLease(projectId, `exec-${randomUUID()}`, signal);
    const timer = setInterval(() => {
      lease.refresh().catch(() => console.error('[RemoteExecution] Heavy-work semaphore refresh failed'));
    }, 20_000);
    try {
      return await this.request<ExecResult>(projectId, 'exec', { command }, 0, signal);
    } finally {
      clearInterval(timer);
      await lease.release().catch(() => console.error('[RemoteExecution] Heavy-work semaphore release failed'));
    }
  }

  static async startVite(projectId: string): Promise<{ status: string }> {
    return await this.request(projectId, 'vite/start');
  }

  static async stopVite(projectId: string): Promise<{ status: string }> {
    return await this.request(projectId, 'vite/stop');
  }

  static async verifyBuild(projectId: string, signal?: AbortSignal, options?: { repairImports: boolean }): Promise<{ success: boolean; output: string }> {
    const payload = options ?? {};
    if (process.env.RUNNER_POOL_V2 !== 'true') return await this.request(projectId, 'build/verify', payload, 0, signal);
    return withRunnerHeavyWorkLease(projectId, `verify-${randomUUID()}`, () => this.request(projectId, 'build/verify', payload, 0, signal), signal);
  }

  static async diagnoseBuild(projectId: string, uiTests?: DatabaseUiContract, signal?: AbortSignal): Promise<{ success: boolean; errors: string[]; logs: string[]; brand?: { color?: unknown } | null; databaseUi?: {engineVersion?:number;flows:{name:string;passed:boolean}[];proof:string} }> {
    const payload=uiTests?{uiTests}:{};
    if (process.env.RUNNER_POOL_V2 !== 'true') return await this.request(projectId, 'build/diagnose', payload, 0, signal);
    return withRunnerHeavyWorkLease(projectId, `diagnose-${randomUUID()}`, () => this.request(projectId, 'build/diagnose', payload, 0, signal), signal);
  }

  static async checkAndCommitChanges(projectId: string): Promise<boolean> {
    try {
      const res = await this.request<{ hasChanges: boolean }>(projectId, 'git/check-changes');
      return res.hasChanges;
    } catch (e) {
      console.error(`[RemoteExecution] Failed to check git changes for ${projectId}:`, e);
      // If it fails, default to true to ensure we don't accidentally skip a needed checkpoint
      return true;
    }
  }

  static async inspectPreview(projectId: string, path: string, viewport: 'desktop' | 'mobile', signal?: AbortSignal): Promise<unknown> {
    const capture = () => this.request(projectId, 'preview/inspect', { path, viewport }, 0, signal);
    return process.env.RUNNER_POOL_V2 === 'true'
      ? withRunnerHeavyWorkLease(projectId, `inspect-${randomUUID()}`, capture, signal)
      : capture();
  }

  static async captureScreenshot(projectId: string): Promise<{ success: boolean; path?: string; error?: string }> {
    try {
      const request = () => this.request<{ success: boolean; path?: string; error?: string }>(projectId, 'screenshot', {});
      const res = process.env.RUNNER_POOL_V2 === 'true'
        ? await withRunnerHeavyWorkLease(projectId, `screenshot-${randomUUID()}`, request)
        : await request();
      return res;
    } catch (e) {
      console.error(`[RemoteExecution] Failed to capture screenshot for ${projectId}:`, e);
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  static async downloadFile(projectId: string, remotePath: string, maxBytes?: number): Promise<Buffer> {
    const identity = await this.getControlIdentity(projectId);
    const url = `${identity.baseUrl}/_agent/download?path=${encodeURIComponent(remotePath)}`;

    const response = await axios.get(url, {
      headers: {
        ...identity.headers
      },
      responseType: 'arraybuffer',
      ...(maxBytes === undefined ? {} : { maxContentLength: maxBytes }),
      timeout: 30000
    });

    return Buffer.from(response.data);
  }
}
