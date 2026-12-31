// File: server/services/MobileServerManager.ts
import * as k8s from '@kubernetes/client-node';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import PodPool from '../models/PodPool.mongoose.js';
import { requireLegacyRunnerControlSecret } from './runners/runnerControlSecret.js';

export class MobileServerManager {
  private k8sApi: k8s.CustomObjectsApi | null = null;
  // Runner V2 delegates Kubernetes mutations to the controller. Main must not
  // initialize a legacy Kubernetes client (and deliberately has no API token).
  private isCloud = process.env.NODE_ENV === 'production' && process.env.RUNNER_POOL_V2 !== 'true';
  // Tracks: 'STOPPED' | 'BOOTING' | 'READY'
  private podStatuses: Map<string, string> = new Map();

  constructor() {
    if (this.isCloud) {
      try {
        const kc = new k8s.KubeConfig();
        kc.loadFromDefault();
        this.k8sApi = kc.makeApiClient(k8s.CustomObjectsApi);
        this.syncStatuses(); // Start initial sync
      } catch (e) {
        console.error('[MobileServerManager] Failed to load K8s config:', e);
      }
    }
  }

  // ✅ Recover status from existing K8s services on restart
  private async syncStatuses() {
      if (!this.k8sApi) return;
      try {
          // Fix: Use object-based parameters matching ViteServerManager
          const res = await (this.k8sApi as any).listNamespacedCustomObject({
              group: 'serving.knative.dev', 
              version: 'v1', 
              namespace: 'default', 
              plural: 'services', 
              labelSelector: 'app=mobile-runner'
          });
          
          const items = res.body?.items || res.items || [];
          console.log(`[MobileServerManager] 🔄 Syncing: Found ${items.length} active mobile pods.`);
          
          for (const item of items) {
              const projectId = item.metadata?.labels?.project;
              if (projectId) {
                  this.podStatuses.set(projectId, 'BOOTING'); 
              }
          }
      } catch (e) {
          console.error('[MobileServerManager] Sync failed:', e);
      }
  }

  private get dockerImage(): string {
    const projectId = process.env.GCP_PROJECT_ID || 'bump-ai-dev'; 
    const repoName = process.env.GCP_REPO_NAME || 'bumpai-repo';
    return `us-central1-docker.pkg.dev/${projectId}/${repoName}/mobile-runner:latest`;
  }

  public getPodStatus(projectId: string): string {
    return this.podStatuses.get(projectId) || 'STOPPED';
  }

  // ✅ NEW: Allow controller to update status (e.g., when health check succeeds)
  public setPodStatus(projectId: string, status: string): void {
    this.podStatuses.set(projectId, status);
  }

  async keepAlive(projectId: string): Promise<void> {
    if (!this.isCloud) return;
    try {
        let url = `http://metro-${projectId.toLowerCase()}.default.svc.cluster.local`;
        
        const project = await ProjectMetadata.findOne({ aiProjectId: projectId }).select('activeMobilePodId');
        if (project && project.activeMobilePodId) {
            url = `http://pw-mobile-${project.activeMobilePodId.toLowerCase()}.default.svc.cluster.local`;
        }

        const controller = new AbortController();
        setTimeout(() => controller.abort(), 1000); 
        const response = await fetch(`${url}/_agent/health`, { method: 'GET', signal: controller.signal });
        if (response.ok) this.podStatuses.set(projectId, 'READY');
    } catch (e) {}
  }

  async triggerSetup(projectId: string): Promise<void> {
    if (!this.isCloud) return;
    
    let url = `http://metro-${projectId.toLowerCase()}.default.svc.cluster.local`;
    const project = await ProjectMetadata.findOne({ aiProjectId: projectId }).select('+agentSecret +activeMobilePodId');
    
    let secretToUse = project?.agentSecret;

    if (project && project.activeMobilePodId) {
        url = `http://pw-mobile-${project.activeMobilePodId.toLowerCase()}.default.svc.cluster.local`;
        secretToUse = requireLegacyRunnerControlSecret();
    }
    
    if (!project) throw new Error("Project not found");

    const response = await fetch(`${url}/_agent/setup`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-agent-secret': secretToUse!
        },
        body: JSON.stringify({})
    });

    if (!response.ok) throw new Error(`Failed to trigger mobile setup: ${response.statusText}`);
  }

  async triggerAgentStart(projectId: string, webUrl: string, metroUrl: string): Promise<void> {
    if (!this.isCloud) return;

    let url = `http://metro-${projectId.toLowerCase()}.default.svc.cluster.local`;
    const project = await ProjectMetadata.findOne({ aiProjectId: projectId }).select('+agentSecret +activeMobilePodId');
    
    let secretToUse = project?.agentSecret;

    if (project && project.activeMobilePodId) {
        url = `http://pw-mobile-${project.activeMobilePodId.toLowerCase()}.default.svc.cluster.local`;
        secretToUse = requireLegacyRunnerControlSecret();
    }

    if (!project) throw new Error("Project not found");

    const response = await fetch(`${url}/_agent/start`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-agent-secret': secretToUse!
        },
        body: JSON.stringify({ webUrl, metroUrl })
    });

    if (!response.ok) throw new Error(`Failed to trigger mobile agent: ${response.statusText}`);
  }

  async startServer(projectId: string, metadataId?: string): Promise<void> {
    console.log(`[MobileServerManager] 🚀 Starting Mobile Pod Service: ${projectId}${metadataId ? ` (Metadata: ${metadataId})` : ''}`);
    this.podStatuses.set(projectId, 'BOOTING');

    if (this.isCloud && this.k8sApi) {
      await this.startCloudServer(projectId, metadataId);
    }
  }

  async stopServer(projectId: string): Promise<void> {
    this.podStatuses.set(projectId, 'STOPPED');
    if (this.isCloud && this.k8sApi) {
        // In prewarm architecture, we never delete the ksvc just because they disconnect.
        // Knative handles scale-to-zero naturally.
        console.log(`[MobileServerManager] Ignored stop request for ${projectId} to preserve public URL.`);
        return;
    }
  }

  public async deleteCloudServer(uuidOrProjectId: string): Promise<void> {
    if (!this.k8sApi) return;
    
    // UUIDs are short (8 chars for prewarm), but fallback to legacy metro-<id> just in case
    const serviceName = uuidOrProjectId.length < 10 
      ? `pw-mobile-${uuidOrProjectId}`.toLowerCase() 
      : `metro-${uuidOrProjectId}`.toLowerCase();
      
    try {
        console.log(`[MobileServerManager] 🗑️ Explicitly deleting KSVC: ${serviceName}`);
        await (this.k8sApi as any).deleteNamespacedCustomObject({
            group: 'serving.knative.dev',
            version: 'v1',
            namespace: 'default',
            plural: 'services',
            name: serviceName
        });
    } catch (e: any) {
        if (e.response && e.response.statusCode === 404) return;
    }
  }

  private async startCloudServer(projectId: string, metadataId?: string): Promise<void> {
    // Lookup by _id if provided, fallback to aiProjectId
    const query = metadataId ? { _id: metadataId } : { aiProjectId: projectId };
    const project = await ProjectMetadata.findOne(query).select('+agentSecret +userId +activeMobilePodId');
    
    if (!project || !project.agentSecret) throw new Error("Agent Secret missing or Project not found");

    let serviceName = `metro-${projectId}`.toLowerCase();
    let activeUuid = null;
    let isReusingAwakePod = false;

    // 0. Aggressively clean up legacy metro- service if it exists.
    // We strictly prefer the pre-warm architecture (pw-mobile-) now.
    try {
        const legacyName = `metro-${projectId}`.toLowerCase();
        await (this.k8sApi as any).getNamespacedCustomObject({
            group: 'serving.knative.dev',
            version: 'v1',
            namespace: 'default',
            plural: 'services',
            name: legacyName
        });
        console.log(`[MobileServerManager] 🗑️ Found legacy service ${legacyName}. Deleting to force pre-warm path.`);
        await this.deleteCloudServer(projectId); // This handles the metro- prefix
    } catch (e) {}

    // 1. Check if we already have an active pod.
    if (project.activeMobilePodId) {
        const serviceNameCheck = `pw-mobile-${project.activeMobilePodId.toLowerCase()}`;
        
        let serviceExists = false;
        try {
            await (this.k8sApi as any).getNamespacedCustomObject({
                group: 'serving.knative.dev',
                version: 'v1',
                namespace: 'default',
                plural: 'services',
                name: serviceNameCheck
            });
            serviceExists = true;
        } catch (e: any) {
            console.log(`[MobileServerManager] ❌ Existing mobile service ${serviceNameCheck} is missing from K8s. Needs replacement.`);
        }

        if (serviceExists) {
            const checkUrl = `http://${serviceNameCheck}.default.svc.cluster.local/_agent/health`;
            try {
                console.log(`[MobileServerManager] ♻️ Pinging existing pod to ensure it's awake: ${serviceNameCheck}`);
                
                const controller = new AbortController();
                // 3000ms timeout - Knative scale-to-zero wakeups take 1-3 seconds.
                // We MUST give it enough time to route the initial packet.
                // If it takes longer than 3s, it's either broken or cold-booting, so we replace it.
                const id = setTimeout(() => controller.abort(), 3000); 
                const res = await fetch(checkUrl, { signal: controller.signal });
                clearTimeout(id);
                
                if (res.ok) {
                    console.log(`[MobileServerManager] ✅ Existing pod is actively awake and responding.`);
                    activeUuid = project.activeMobilePodId;
                    isReusingAwakePod = true;
                } else {
                    throw new Error(`Pod responded with ${res.status}`);
                }
            } catch (e: any) {
                console.log(`[MobileServerManager] 💤 Pod is sleeping/dead (Timeout/Error: ${e.message}). Dropping it to claim a fresh prewarm pod.`);
                // If it's asleep, we DELETE it to ensure the next pre-warm pod we claim 
                // becomes the new canonical pod for this project.
                try {
                    console.log(`[MobileServerManager] 🗑️ Deleting sleeping pod ${serviceNameCheck} to avoid cold-boot penalty.`);
                    await (this.k8sApi as any).deleteNamespacedCustomObject({
                        group: 'serving.knative.dev',
                        version: 'v1',
                        namespace: 'default',
                        plural: 'services',
                        name: serviceNameCheck
                    });
                } catch (e2) {}
            }
        }
    }

    // 2. If no awake pod, claim a fresh prewarm pod
    if (!activeUuid) {
        console.log(`[MobileServerManager] Attempting to claim fresh prewarm pod for ${projectId}...`);
        const claimedPod = await PodPool.findOneAndUpdate(
            { type: 'mobile', status: 'available' },
            { $set: { status: 'claimed', claimedByProjectId: project._id } },
            { returnDocument: 'after' }
        );

        activeUuid = claimedPod?.uuid || null;

        if (activeUuid) {
            // Delete the OLD ksvc to ensure it doesn't linger and cost money
            const oldServicesToDelete = [
                project.activeMobilePodId ? `pw-mobile-${project.activeMobilePodId}`.toLowerCase() : null,
                `metro-${projectId}`.toLowerCase() 
            ].filter(Boolean);

            for (const oldServiceName of oldServicesToDelete) {
                if (oldServiceName === `pw-mobile-${activeUuid}`.toLowerCase()) continue;
                
                try {
                    await (this.k8sApi as any).deleteNamespacedCustomObject({
                        group: 'serving.knative.dev',
                        version: 'v1',
                        namespace: 'default',
                        plural: 'services',
                        name: oldServiceName
                    });
                    console.log(`[MobileServerManager] 🗑️ Deleted old/legacy ksvc: ${oldServiceName}`);
                } catch (e: any) {}
            }

            // Update DB with new pod - ensure we use the specific document ID
            await ProjectMetadata.updateOne(
                { _id: project._id },
                { $set: { activeMobilePodId: activeUuid } }
            );
            
            console.log(`[MobileServerManager] ✅ Claimed prewarm pod pw-mobile-${activeUuid} for Metadata: ${project._id}`);
        } else {
            console.warn(`[MobileServerManager] ⚠️ Prewarm pool empty! Falling back to standard cold boot.`);
        }
    }

    if (activeUuid) {
        serviceName = `pw-mobile-${activeUuid}`.toLowerCase();
    }

    // 2. Construct Safe Paths
    const safeUserId = project.userId.replace(/\|/g, '_');
    const nfsSubPath = `projects/user-${safeUserId}/project-${projectId}`;

    // 3. Define Knative Service Payload
    const gcpProjectId = process.env.GCP_PROJECT_ID || 'your-cloud-project';

    // Generate a URL that redirects to the actual GCS signed URL
    // We use the public domain to bypass the network policy that blocks internal IPs
    const devDomain = process.env.DEV_SERVER_DOMAIN || 'devbuilder.example.com';
    const protocol = process.env.DOMAIN_NAME ? 'https' : 'http';
    const mainAppHost = process.env.NODE_ENV === 'production'
      ? (process.env.DOMAIN_NAME || 'devbuilder.example.com')
      : 'host.docker.internal:3001';
      
    const downloadUrl = `${protocol}://${mainAppHost}/api/internal/project-zip/${projectId}?secret=${project.agentSecret}&type=mobile`;

    if (activeUuid) {
        if (isReusingAwakePod) {
            console.log(`[MobileServerManager] Pod is already running user code. Skipping KSVC creation.`);
        } else {
            console.log(`[MobileServerManager] Skipping KSVC creation for fresh prewarm pod ${serviceName}`);
            // For mobile, the env injection happens via triggerAgentStart /_agent/start,
            // which the frontend will call automatically. No extraction needed.
        }
        return;
    }

    console.log(`[MobileServerManager] Generated dynamic downloadUrl for cold boot: ${downloadUrl}`);

    const knativePayload = {
      apiVersion: 'serving.knative.dev/v1',
      kind: 'Service',
      metadata: { 
        name: serviceName, 
        namespace: 'default',
        labels: { 'app': 'mobile-runner', 'project': projectId },
        annotations: {
          'networking.knative.dev/disable-auto-tls': 'true',
          'networking.knative.dev/disable-external-domain-tls': 'true',
        }
      },
      spec: {
        template: {
          metadata: {
            labels: {
              'app': 'mobile-runner',
              'project': projectId,
              'bumpai-runner': 'true',
              'bumpai-runner-type': 'mobile',
            },
            annotations: { 'autoscaling.knative.dev/scale-to-zero-pod-retention-period': '5m' }
          },
          spec: {
            automountServiceAccountToken: false,
            runtimeClassName: 'gvisor',
            initContainers: [{
              name: 'gcs-init',
              image: 'alpine:latest',
              command: ['/bin/sh', '-c'],
              args: [
                `mkdir -p /app && ` +
                `echo "Downloading project from secure signed URL..." && ` +
                `wget -qO /tmp/project.tar.gz "$DOWNLOAD_URL" && ` +
                `tar -xzf /tmp/project.tar.gz -C /app && ` +
                `rm /tmp/project.tar.gz`
              ],
              env: [{ name: 'DOWNLOAD_URL', value: downloadUrl }],
              volumeMounts: [{ name: 'ephemeral-data', mountPath: '/app' }]
            }],
            containers: [{
              image: this.dockerImage,
              imagePullPolicy: 'Always', 
              ports: [{ containerPort: 3000 }],
              env: [
                { name: 'PROJECT_ID', value: `project-${projectId}` },
                { name: 'AGENT_SECRET', value: project.agentSecret },
                { name: 'SERVICE_MODE', value: 'mobile' }
              ],
              volumeMounts: [{ name: 'ephemeral-data', mountPath: '/app' }],
              resources: {
                requests: {
                  cpu: '100m',
                  memory: '512Mi',
                  'ephemeral-storage': '500Mi'
                },
                limits: {
                  cpu: '1000m',
                  memory: '2Gi',
                  'ephemeral-storage': '2Gi'
                }
              },
            }],
            volumes: [{ name: 'ephemeral-data', emptyDir: {} }]
          }
        }
      }
    };

    try {
        console.log(`[MobileServerManager] [DEBUG] Calling createNamespacedCustomObject for ${serviceName}`);
        // Fix: Use object-based parameters matching ViteServerManager
        await (this.k8sApi as any).createNamespacedCustomObject({
            group: 'serving.knative.dev',
            version: 'v1',
            namespace: 'default',
            plural: 'services',
            body: knativePayload
        });
        console.log(`[MobileServerManager] [DEBUG] createNamespacedCustomObject SUCCESS for ${serviceName}`);
    } catch (e: any) {
        const code = e.response?.statusCode || e.body?.code || e.statusCode;
        const msg = e.response?.body?.message || e.message || '';
        
        if (code === 409 || msg.includes('already exists')) {
            console.log(`[MobileServerManager] [DEBUG] Service ${serviceName} already exists (409). Treating as success.`);
            return;
        }
        
        console.error('[MobileServerManager] Error creating service:', JSON.stringify(e, null, 2));
        this.podStatuses.set(projectId, 'STOPPED');
        throw e;
    }
  }
}

export const mobileServerManager = new MobileServerManager();
