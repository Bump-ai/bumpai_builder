// File: server/services/vite/VitePrewarmManager.ts
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import PodPool from '../../models/PodPool.mongoose.js';
import { viteKnativeService } from './ViteKnativeService.js';
import { requireLegacyRunnerControlSecret } from '../runners/runnerControlSecret.js';

export class VitePrewarmManager {
  /**
   * Checks if a prewarm pod is awake and responding
   */
  async isPrewarmPodAwake(podUuid: string): Promise<boolean> {
    const checkUrl = `http://pw-vite-${podUuid.toLowerCase()}.default.svc.cluster.local/_agent/health`;
    try {
      const controller = new AbortController();
      const id = setTimeout(() => controller.abort(), 1500);
      const res = await fetch(checkUrl, {
        headers: { 'x-agent-secret': requireLegacyRunnerControlSecret() },
        signal: controller.signal
      });
      clearTimeout(id);
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Claims a fresh prewarm pod from the pool
   */
  async claimFreshPrewarmPod(project: any): Promise<string | null> {
    const claimedPod = await PodPool.findOneAndUpdate(
      { type: 'vite', status: 'available' },
      { $set: { status: 'claimed', claimedByProjectId: project._id } },
      { returnDocument: 'after' }
    );

    const activeUuid = claimedPod?.uuid || null;

    if (activeUuid) {
      // Delete old ksvc to prevent lingering costs
      const oldServicesToDelete = [
        project.activeVitePodId ? `pw-vite-${project.activeVitePodId}`.toLowerCase() : null,
        `proj-${project.aiProjectId}`.toLowerCase()
      ].filter(Boolean);

      for (const oldServiceName of oldServicesToDelete) {
        if (oldServiceName === `pw-vite-${activeUuid}`.toLowerCase()) continue;
        await viteKnativeService.deleteKsvc(oldServiceName as string);
      }

      // Update DB with new pod
      await ProjectMetadata.updateOne(
        { _id: project._id },
        { $set: { activeVitePodId: activeUuid } }
      );

      console.log(`[VitePrewarmManager] ✅ Claimed prewarm pod pw-vite-${activeUuid}`);
    }

    return activeUuid;
  }

  /**
   * Restores project from GCS to a fresh prewarm pod
   */
  async restoreProjectToPrewarmPod(internalUrl: string, downloadUrl: string): Promise<boolean> {
    const prewarmAgentSecret = requireLegacyRunnerControlSecret();
    const response = await fetch(`${internalUrl}/_agent/project/restore`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-agent-secret': prewarmAgentSecret
      },
      body: JSON.stringify({ downloadUrl })
    });

    if (!response.ok) throw new Error(`Agent restore failed: ${response.statusText}`);
    return true;
  }

  /**
   * Waits for Vite dev server to be ready (serving HTML)
   */
  async waitForViteReady(agentInternalUrl: string, timeoutMs = 30000): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const controller = new AbortController();
        const id = setTimeout(() => controller.abort(), 3000);
        const res = await fetch(`${agentInternalUrl}/`, {
          signal: controller.signal,
          headers: { 'Accept': 'text/html' }
        });
        clearTimeout(id);

        const contentType = res.headers.get('content-type') || '';
        if (res.status === 200 && contentType.includes('text/html')) {
          return true;
        }
      } catch {
        // Vite not ready yet
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    return false;
  }

  /**
   * Waits for Knative service to be available
   */
  async waitForService(url: string, timeoutMs = 60000): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const controller = new AbortController();
        const id = setTimeout(() => controller.abort(), 2000);
        const res = await fetch(url, { signal: controller.signal });
        clearTimeout(id);
        if (res.status === 200) return true;
      } catch {
        // Service not ready yet
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    return false;
  }
}

export const vitePrewarmManager = new VitePrewarmManager();
