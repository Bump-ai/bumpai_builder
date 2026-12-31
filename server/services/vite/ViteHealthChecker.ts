// File: server/services/vite/ViteHealthChecker.ts
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { requireLegacyRunnerControlSecret } from '../runners/runnerControlSecret.js';

type PodStatus = 'STOPPED' | 'BOOTING' | 'READY';

export class ViteHealthChecker {
  private podStatuses: Map<string, PodStatus> = new Map();
  private isCloud: boolean;

  constructor(isCloud: boolean) {
    this.isCloud = isCloud;
  }

  /**
   * Gets cached pod status
   */
  getPodStatus(projectId: string): PodStatus {
    return this.podStatuses.get(projectId) || 'STOPPED';
  }

  /**
   * Sets pod status
   */
  setPodStatus(projectId: string, status: PodStatus): void {
    this.podStatuses.set(projectId, status);
  }

  /**
   * Performs live HTTP health check against the pod
   */
  async checkPodHealth(projectId: string, portAllocations?: Map<string, any>): Promise<boolean> {
    try {
      let url = '';
      let secretToUse: string | undefined;

      if (this.isCloud) {
        const project = await ProjectMetadata.findOne({ aiProjectId: projectId }).select('+agentSecret +activeVitePodId');
        if (project) {
          if (project.activeVitePodId) {
            url = `http://pw-vite-${project.activeVitePodId.toLowerCase()}.default.svc.cluster.local`;
            secretToUse = requireLegacyRunnerControlSecret();
          } else {
            url = `http://proj-${projectId.toLowerCase()}.default.svc.cluster.local`;
            secretToUse = project.agentSecret;
          }
        }
      } else if (portAllocations) {
        const allocation = portAllocations.get(projectId);
        if (allocation && allocation.inUse) {
          url = `http://localhost:${allocation.port}`;
          const project = await ProjectMetadata.findOne({ aiProjectId: projectId }).select('+agentSecret');
          secretToUse = project?.agentSecret;
        }
      }

      if (url) {
        const controller = new AbortController();
        const id = setTimeout(() => controller.abort(), 5000);
        const response = await fetch(`${url}/_agent/health`, {
          method: 'GET',
          headers: { 'x-agent-secret': secretToUse! },
          signal: controller.signal
        });
        clearTimeout(id);
        if (response.ok) {
          this.podStatuses.set(projectId, 'READY');
          return true;
        }
      }
    } catch {
      // If it times out or fails, it's not ready
    }
    return false;
  }

  /**
   * Keep-alive ping to prevent pod from scaling to zero
   */
  async keepAlive(projectId: string, portAllocations?: Map<string, any>): Promise<void> {
    if (!projectId) return;
    try {
      let url = '';
      if (this.isCloud) {
        const project = await ProjectMetadata.findOne({ aiProjectId: projectId }).select('activeVitePodId');
        if (project && project.activeVitePodId) {
          url = `http://pw-vite-${project.activeVitePodId.toLowerCase()}.default.svc.cluster.local`;
        } else {
          url = `http://proj-${projectId.toLowerCase()}.default.svc.cluster.local`;
        }
      } else if (portAllocations) {
        const allocation = portAllocations.get(projectId);
        if (allocation && allocation.inUse) {
          url = `http://localhost:${allocation.port}`;
        }
      }

      if (url) {
        const controller = new AbortController();
        const id = setTimeout(() => controller.abort(), 5000);

        let secretToUse: string | undefined;
        const project = await ProjectMetadata.findOne({ aiProjectId: projectId }).select('+agentSecret +activeVitePodId');
        if (project) {
          secretToUse = project.activeVitePodId
            ? requireLegacyRunnerControlSecret()
            : project.agentSecret;
        }

        const response = await fetch(`${url}/_agent/health`, {
          method: 'GET',
          headers: { 'x-agent-secret': secretToUse! },
          signal: controller.signal
        });
        clearTimeout(id);
        if (response.ok && this.getPodStatus(projectId) !== 'READY') {
          this.podStatuses.set(projectId, 'READY');
        }
      }
    } catch {
      // Silently ignore keep-alive failures
    }
  }
}
