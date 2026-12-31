// File: server/services/vite/ViteServerManager.ts
import { sendToSession } from '../SocketManager.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { ViteKnativeService, viteKnativeService } from './ViteKnativeService.js';
import { VitePrewarmManager, vitePrewarmManager } from './VitePrewarmManager.js';
import { ViteLocalRunner, viteLocalRunner } from './ViteLocalRunner.js';
import { ViteHealthChecker } from './ViteHealthChecker.js';
import { runnerIdentityService } from '../runners/RunnerIdentityService.js';
import { isLocalMode } from '../../local/config.js';
import { localRunnerRuntime } from '../../local/runnerRuntime.js';

type PodStatus = 'STOPPED' | 'BOOTING' | 'READY';

interface StartOptions {
  silent?: boolean;
  broadcastUrl?: boolean;
}

export class ViteServerManager {
  private knativeService: ViteKnativeService;
  private prewarmManager: VitePrewarmManager;
  private localRunner: ViteLocalRunner;
  private healthChecker: ViteHealthChecker;
  private isCloud = process.env.NODE_ENV === 'production';

  constructor() {
    this.knativeService = viteKnativeService;
    this.prewarmManager = vitePrewarmManager;
    this.localRunner = viteLocalRunner;
    this.healthChecker = new ViteHealthChecker(this.isCloud);

    if (this.isCloud) {
      console.log('[ViteServerManager] ☁️ Running in CLOUD mode (Knative)');
    } else {
      console.log('[ViteServerManager] 💻 Running in LOCAL mode');
    }
  }

  public getPodStatus(projectId: string): PodStatus {
    if (isLocalMode()) return localRunnerRuntime.getStatus(projectId);
    return this.healthChecker.getPodStatus(projectId);
  }

  public async checkPodHealth(projectId: string): Promise<boolean> {
    if (isLocalMode()) return localRunnerRuntime.checkHealth(projectId);
    return this.healthChecker.checkPodHealth(projectId);
  }

  async keepAlive(projectId: string): Promise<void> {
    if (isLocalMode()) return;
    return this.healthChecker.keepAlive(projectId);
  }

  async startServer(
    projectPath: string,
    projectId: string,
    sessionId: string,
    optionsOrSilent: StartOptions | boolean = false,
    metadataId?: string
  ): Promise<void> {
    const options: StartOptions = typeof optionsOrSilent === 'boolean'
      ? { silent: optionsOrSilent, broadcastUrl: true }
      : { silent: false, broadcastUrl: true, ...optionsOrSilent };

    console.log(`[ViteServerManager] 🚀 startServer Project: ${projectId}${metadataId ? ` (Metadata: ${metadataId})` : ''} (Silent: ${options.silent})`);

    this.healthChecker.setPodStatus(projectId, 'BOOTING');
    if (!options.silent) {
      sendToSession(sessionId, { type: 'pod_status', status: 'booting' });
    }

    try {
      // Runner V2 only verifies the durable, fenced runner identity and does not
      // need Kubernetes mutation credentials in the web workload.
      if (isLocalMode()) {
        const identity = await localRunnerRuntime.ensureReady(projectId);
        if (!options.silent && options.broadcastUrl) {
          sendToSession(sessionId, { type: 'preview_url_update', url: identity.publicUrl, isAlreadyRunning: true });
        }
      } else if (this.isCloud && (process.env.RUNNER_POOL_V2 === 'true' || this.knativeService.getApi())) {
        await this.startCloudServer(projectPath, projectId, sessionId, options, metadataId);
      } else {
        await this.localRunner.startLocalServer(
          projectPath,
          projectId,
          sessionId,
          options,
          (status) => this.healthChecker.setPodStatus(projectId, status)
        );
      }

      this.healthChecker.setPodStatus(projectId, 'READY');
      if (!options.silent) {
        sendToSession(sessionId, { type: 'pod_status', status: 'ready' });
      }
    } catch (error) {
      console.error(`[ViteServerManager] Start failed for ${projectId}`, error);
      this.healthChecker.setPodStatus(projectId, 'STOPPED');
      if (!options.silent) {
        sendToSession(sessionId, { type: 'error', error: 'Failed to start development environment.' });
      }
    }
  }

  async stopServer(projectId: string): Promise<void> {
    if (isLocalMode()) {
      await localRunnerRuntime.stop(projectId);
      this.healthChecker.setPodStatus(projectId, 'STOPPED');
      return;
    }
    this.healthChecker.setPodStatus(projectId, 'STOPPED');
    if (this.isCloud) {
      return; // Knative handles scale-to-zero naturally
    }
    await this.localRunner.stopLocalServer(projectId);
  }

  async stopAllServers(): Promise<void> {
    if (isLocalMode()) return localRunnerRuntime.stopAll();
    if (this.isCloud) return;
    await this.localRunner.stopAllServers();
  }

  public async deleteCloudServer(uuidOrProjectId: string): Promise<void> {
    if (isLocalMode()) return localRunnerRuntime.stop(uuidOrProjectId, { checkpoint: false });
    const serviceName = uuidOrProjectId.length < 10
      ? `pw-vite-${uuidOrProjectId}`.toLowerCase()
      : `proj-${uuidOrProjectId}`.toLowerCase();
    await this.knativeService.deleteKsvc(serviceName);
  }

  public getProjectUrl(projectId: string, activeUuid?: string | null): string | null {
    if (isLocalMode()) return localRunnerRuntime.getProjectUrl(projectId);
    if (this.isCloud) {
      const devDomain = process.env.DEV_SERVER_DOMAIN || 'devbuilder.example.com';
      if (activeUuid) {
        return `https://pw-vite-${activeUuid.toLowerCase()}.${devDomain}`;
      }
      return `https://proj-${projectId.toLowerCase()}.${devDomain}`;
    }
    return this.localRunner.getProjectUrl(projectId);
  }

  private async startCloudServer(
    projectPath: string,
    projectId: string,
    sessionId: string,
    options: StartOptions,
    metadataId?: string
  ): Promise<void> {
    if (process.env.RUNNER_POOL_V2 === 'true') {
      const identity = await runnerIdentityService.getForProject(projectId);
      const response = await fetch(`${identity.baseUrl}/_agent/health`, {
        headers: identity.headers,
        signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) throw new Error(`Runner V2 health returned status ${response.status}`);
      const health = await response.json() as { status?: string; vite?: string; runnerId?: string; leaseVersion?: string };
      if (health.status !== 'ok' || health.vite !== 'running' ||
          health.runnerId !== identity.runnerId || health.leaseVersion !== String(identity.leaseVersion)) {
        throw new Error('Runner V2 health identity verification failed');
      }
      if (!options.silent && options.broadcastUrl && identity.publicUrl) {
        sendToSession(sessionId, { type: 'preview_url_update', url: identity.publicUrl, isAlreadyRunning: true });
      }
      return;
    }

    const query = metadataId ? { _id: metadataId } : { aiProjectId: projectId };
    const project = await ProjectMetadata.findOne(query).select('+agentSecret +hasSuccessfulBuild +activeVitePodId');

    if (!project || !project.agentSecret) throw new Error('Agent Secret missing or Project not found');

    let serviceName = `proj-${projectId}`.toLowerCase();
    let activeUuid: string | null = null;
    let isReusingAwakePod = false;

    // Check if existing pod is awake
    if (project.activeVitePodId) {
      if (await this.prewarmManager.isPrewarmPodAwake(project.activeVitePodId)) {
        activeUuid = project.activeVitePodId;
        isReusingAwakePod = true;
      }
    }

    // Claim fresh prewarm pod if needed
    if (!activeUuid) {
      activeUuid = await this.prewarmManager.claimFreshPrewarmPod(project);
    }

    if (activeUuid) {
      serviceName = `pw-vite-${activeUuid}`.toLowerCase();
    }

    const internalUrl = this.knativeService.generateInternalUrl(serviceName);
    const publicUrl = this.knativeService.generatePublicUrl(serviceName);
    const downloadUrl = this.knativeService.generateDownloadUrl(projectId, project.agentSecret);

    const userMatch = projectPath.match(/user-[^/]+/);
    const userId = userMatch ? userMatch[0] : 'unknown-user';

    // PREWARM FAST PATH
    if (activeUuid) {
      await this.handlePrewarmFastPath(
        internalUrl, publicUrl, downloadUrl, projectId,
        isReusingAwakePod, project.hasSuccessfulBuild, userId,
        sessionId, options
      );
      return;
    }

    // FALLBACK COLD BOOT PATH
    await this.handleColdBoot(
      serviceName, projectId, userId, downloadUrl,
      project.agentSecret, publicUrl, internalUrl, sessionId, options
    );
  }

  private async handlePrewarmFastPath(
    internalUrl: string,
    publicUrl: string,
    downloadUrl: string,
    projectId: string,
    isReusingAwakePod: boolean,
    hasSuccessfulBuild: boolean,
    userId: string,
    sessionId: string,
    options: StartOptions
  ): Promise<void> {
    console.log('[ViteServerManager] Handling Prewarm Fast Path...');
    const isInternalReady = await this.prewarmManager.waitForService(internalUrl, 90000);
    if (!isInternalReady) throw new Error(`Prewarm internal service check failed for ${internalUrl}`);

    if (isReusingAwakePod) {
      console.log('[ViteServerManager] Pod is already running user code. Skipping GCS restore.');
    } else if (hasSuccessfulBuild) {
      console.log('[ViteServerManager] Requesting agent to restore code from GCS...');
      try {
        await this.prewarmManager.restoreProjectToPrewarmPod(internalUrl, downloadUrl);
        console.log('[ViteServerManager] ✅ Agent restore triggered successfully.');

        console.log('[ViteServerManager] ⏳ Waiting for Vite to be ready after restore...');
        const viteReady = await this.prewarmManager.waitForViteReady(internalUrl, 30000);
        if (viteReady) {
          console.log('[ViteServerManager] ✅ Vite confirmed ready after restore.');
        } else {
          console.warn('[ViteServerManager] ⚠️ Vite readiness check timed out. Proceeding anyway.');
        }
      } catch (e) {
        console.error('[ViteServerManager] ❌ Failed to restore project to prewarm pod:', e);
      }
    } else {
      console.log('[ViteServerManager] New project detected. Using template in prewarm pod.');
    }

    if (!options.silent && options.broadcastUrl) {
      sendToSession(sessionId, { type: 'preview_url_update', url: publicUrl, isAlreadyRunning: true });
    }
  }

  private async handleColdBoot(
    serviceName: string,
    projectId: string,
    userId: string,
    downloadUrl: string,
    agentSecret: string,
    publicUrl: string,
    internalUrl: string,
    sessionId: string,
    options: StartOptions
  ): Promise<void> {
    console.log('[ViteServerManager] Cold boot for', projectId);

    await this.knativeService.createColdBootKsvc(
      serviceName, projectId, userId, downloadUrl, agentSecret, publicUrl
    );

    const isInternalReady = await this.prewarmManager.waitForService(internalUrl, 90000);
    if (!isInternalReady) throw new Error('Internal service check failed');

    if (!options.silent && options.broadcastUrl) {
      sendToSession(sessionId, { type: 'preview_url_update', url: publicUrl, isAlreadyRunning: true });
    }
  }
}

export const viteServerManager = new ViteServerManager();
