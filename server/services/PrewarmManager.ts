import * as k8s from '@kubernetes/client-node';
import { v4 as uuidv4 } from 'uuid';
import PodPool from '../models/PodPool.mongoose.js';
import mongoose from 'mongoose';
import { requireLegacyRunnerControlSecret } from './runners/runnerControlSecret.js';

const TARGET_PREWARM_COUNT = parseInt(process.env.PREWARM_POOL_SIZE || '5', 10);
const GCP_PROJECT_ID = process.env.GCP_PROJECT_ID || 'bump-ai-dev';
const DOMAIN_NAME = process.env.DOMAIN_NAME || 'devbuilder.example.com';
const DEV_SERVER_DOMAIN = process.env.DEV_SERVER_DOMAIN || 'devbuilder.example.com';
const PROTOCOL = process.env.DOMAIN_NAME ? 'https' : 'http';

export class PrewarmManager {
  private k8sApi: k8s.CustomObjectsApi | null = null;
  private isCloud = process.env.NODE_ENV === 'production';
  private intervalId: NodeJS.Timeout | null = null;

  constructor() {
    if (this.isCloud) {
      try {
        const kc = new k8s.KubeConfig();
        kc.loadFromDefault();
        this.k8sApi = kc.makeApiClient(k8s.CustomObjectsApi);
        console.log('[PrewarmManager] ☁️ Initialized in CLOUD mode');
      } catch (e) {
        console.error('[PrewarmManager] Failed to load K8s config:', e);
      }
    }
  }

  public start() {
    if (!this.isCloud || !this.k8sApi) {
      console.log('[PrewarmManager] Skipping startup (not in cloud mode)');
      return;
    }

    console.log(`[PrewarmManager] 🚀 Starting Prewarm Worker (Target: ${TARGET_PREWARM_COUNT} pods)`);
    // Run the loop every 15 seconds
    this.intervalId = setInterval(() => this.maintainPools(), 15000);
    // Trigger immediately
    this.maintainPools();
  }

  public stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  private async maintainPools() {
    try {
      await this.maintainPool('vite');
      // await this.maintainPool('mobile');
    } catch (e) {
      console.error('[PrewarmManager] Error in maintainPools loop:', e);
    }
  }

  private async maintainPool(type: 'vite' | 'mobile') {
    // 1. Health check: Prune dead or crashing pods from the DB BEFORE counting
    await this.pruneDeadPods(type);

    // 2. Count remaining healthy available pods
    const availableCount = await PodPool.countDocuments({ type, status: 'available' });
    
    if (availableCount < TARGET_PREWARM_COUNT) {
      const needed = TARGET_PREWARM_COUNT - availableCount;
      console.log(`[PrewarmManager] 🔄 Need ${needed} more ${type} pods. Spinning them up...`);

      // Create in batches to avoid overwhelming the K8s API
      for (let i = 0; i < needed; i++) {
        await this.createPrewarmPod(type);
        // Add a tiny delay between creation requests
        await new Promise(res => setTimeout(res, 500));
      }
    }
  }

  private async pruneDeadPods(type: 'vite' | 'mobile') {
    if (!this.k8sApi) return;
    
    // Find all 'available' pods in the DB that we *think* are ready
    const dbPods = await PodPool.find({ type, status: 'available' });
    if (dbPods.length === 0) return;

    try {
        // Query Kubernetes for all Knative services with the prewarm label
        const res = await (this.k8sApi as any).listNamespacedCustomObject({
            group: 'serving.knative.dev',
            version: 'v1',
            namespace: 'default',
            plural: 'services',
            labelSelector: `app=${type}-runner,prewarm=true`
        });

        const k8sItems = res.body?.items || res.items || [];
        const k8sServiceNames = new Set(k8sItems.map((item: any) => item.metadata.name));

        const deadPodIds: string[] = [];

        // Check if each DB pod actually exists in Kubernetes and is generally healthy
        for (const pod of dbPods) {
            const serviceName = `pw-${type}-${pod.uuid}`;
            const existsInK8s = k8sServiceNames.has(serviceName);

            // Additionally, if it's older than 10 minutes, we could do a direct HTTP ping here 
            // if we wanted to be extremely thorough, but simply checking existence in K8s 
            // covers 95% of crash/eviction scenarios because K8s drops the service endpoints.
            // Also, Knative status conditions can indicate if a service is failing to provision.
            
            let isHealthy = existsInK8s;
            if (existsInK8s) {
                const k8sPod = k8sItems.find((item: any) => item.metadata.name === serviceName);
                // Check Knative conditions. If the "Ready" condition is False, it's crashed/failing.
                const readyCondition = k8sPod?.status?.conditions?.find((c: any) => c.type === 'Ready');
                if (readyCondition && readyCondition.status === 'False') {
                    isHealthy = false;
                    console.log(`[PrewarmManager] ⚠️ Pod ${serviceName} is in K8s but reported NOT READY. Reason: ${readyCondition.reason}`);
                } else {
                    // 🔥 KEEP WARM PING: Prevent Knative from scaling this idle prewarm pod to zero
                    try {
                        const controller = new AbortController();
                        setTimeout(() => controller.abort(), 2000);
                        fetch(`http://${serviceName}.default.svc.cluster.local/_agent/health`, {
                            headers: { 'x-agent-secret': requireLegacyRunnerControlSecret() },
                            signal: controller.signal
                        }).catch(() => {});
                    } catch(e) {}
                }
            }

            if (!isHealthy) {
                console.log(`[PrewarmManager] 🧹 Pruning dead prewarm pod from DB: ${serviceName}`);
                deadPodIds.push(pod._id);
                
                // Ensure it's fully deleted from K8s to free up resources if it was just stuck
                try {
                    await (this.k8sApi as any).deleteNamespacedCustomObject({
                        group: 'serving.knative.dev',
                        version: 'v1',
                        namespace: 'default',
                        plural: 'services',
                        name: serviceName
                    });
                } catch (e) { /* ignore 404s */ }
            }
        }

        // Delete dead pods from DB so the maintainPool loop will replace them
        if (deadPodIds.length > 0) {
            await PodPool.deleteMany({ _id: { $in: deadPodIds } });
            console.log(`[PrewarmManager] ✅ Pruned ${deadPodIds.length} dead ${type} pods from pool.`);
        }
    } catch (e) {
        console.error(`[PrewarmManager] Error during health check pruning:`, e);
    }
  }

  private async createPrewarmPod(type: 'vite' | 'mobile') {
    const uuid = uuidv4().substring(0, 8); // Short UUID is fine for service names
    const serviceName = `pw-${type}-${uuid}`;

    try {
      if (type === 'vite') {
        await this.createViteKsvc(serviceName, uuid);
      } else {
        await this.createMobileKsvc(serviceName, uuid);
      }

      // Add to database only after successful K8s creation
      await PodPool.create({
        uuid,
        type,
        status: 'available'
      });

      console.log(`[PrewarmManager] ✅ Created new available prewarm pod: ${serviceName}`);
    } catch (e: any) {
      console.error(`[PrewarmManager] ❌ Failed to create ${serviceName}:`, e.message || e);
    }
  }

  private async createViteKsvc(serviceName: string, uuid: string) {
    if (!this.k8sApi) return;
    
    // We use a generic template endpoint that returns an empty default template zip
    // This allows the init-container to execute exactly like normal, but fast and without user logic.
    const mainAppHost = process.env.NODE_ENV === 'production' ? DOMAIN_NAME : 'host.docker.internal:3001';
    // You should ensure this endpoint exists in server/routes/projectRoutes.ts or similar
    const genericDownloadUrl = `${PROTOCOL}://${mainAppHost}/api/internal/prewarm-template/vite`;

    const repoName = process.env.GCP_REPO_NAME || 'bumpai-repo';
    const dockerImage = `us-central1-docker.pkg.dev/${GCP_PROJECT_ID}/${repoName}/vite-runner:latest`;

    const knativePayload = {
      apiVersion: 'serving.knative.dev/v1',
      kind: 'Service',
      metadata: { 
        name: serviceName, 
        namespace: 'default',
        labels: { 'app': 'vite-runner', 'prewarm': 'true' },
        annotations: {
          'networking.knative.dev/disable-auto-tls': 'true',
          'networking.knative.dev/disable-external-domain-tls': 'true',
        }
      },
      spec: {
        template: {
          metadata: {
            labels: {
              'bumpai-runner': 'true',
              'bumpai-runner-type': 'vite',
            },
            annotations: {
              'autoscaling.knative.dev/scale-to-zero-pod-retention-period': '5m',
            }
          },
          spec: {
            automountServiceAccountToken: false,
            timeoutSeconds: 86400,
            responseStartTimeoutSeconds: 0,
            idleTimeoutSeconds: 0,
            runtimeClassName: 'gvisor',
            initContainers: [{
              name: 'gcs-init',
              image: 'alpine:latest',
              command: ['/bin/sh', '-c'],
              args: [
                `mkdir -p /app && ` +
                `echo "Downloading base template for prewarm..." && ` +
                `wget -qO /tmp/project.tar.gz "$DOWNLOAD_URL" && ` +
                `tar -xzf /tmp/project.tar.gz -C /app && ` +
                `rm /tmp/project.tar.gz`
              ],
              env: [{ name: 'DOWNLOAD_URL', value: genericDownloadUrl }],
              volumeMounts: [{ name: 'ephemeral-data', mountPath: '/app' }]
            }],
            containers: [{
              image: dockerImage,
              imagePullPolicy: 'Always', 
              ports: [{ containerPort: 3000 }], 
              env: [
                // We use generic UUIDs here, not actual user/project IDs
                { name: 'PROJECT_ID', value: `prewarm-${uuid}` },
                { name: 'USER_ID', value: 'prewarm-user' },
                { name: 'NODE_ENV', value: 'development' },
                { name: 'AGENT_SECRET', value: requireLegacyRunnerControlSecret() },
                { name: 'PUBLIC_URL', value: `${PROTOCOL}://${serviceName}.${DEV_SERVER_DOMAIN}` }
              ],
              volumeMounts: [{ name: 'ephemeral-data', mountPath: '/app' }],
              resources: {
                requests: { cpu: '100m', memory: '512Mi', 'ephemeral-storage': '500Mi' },
                limits: { cpu: '1000m', memory: '2Gi', 'ephemeral-storage': '2Gi' }
              },
            }],
            volumes: [{ name: 'ephemeral-data', emptyDir: {} }]
          }
        }
      }
    };

    await (this.k8sApi as any).createNamespacedCustomObject({  
      group: 'serving.knative.dev',  
      version: 'v1',  
      namespace: 'default',  
      plural: 'services',  
      body: knativePayload  
    });
  }

  private async createMobileKsvc(serviceName: string, uuid: string) {
    if (!this.k8sApi) return;
    
    const mainAppHost = process.env.NODE_ENV === 'production' ? DOMAIN_NAME : 'host.docker.internal:3001';
    const genericDownloadUrl = `${PROTOCOL}://${mainAppHost}/api/internal/prewarm-template/mobile`;
    const repoName = process.env.GCP_REPO_NAME || 'bumpai-repo';
    const dockerImage = `us-central1-docker.pkg.dev/${GCP_PROJECT_ID}/${repoName}/mobile-runner:latest`;

    const knativePayload = {
      apiVersion: 'serving.knative.dev/v1',
      kind: 'Service',
      metadata: { 
        name: serviceName, 
        namespace: 'default',
        labels: { 'app': 'mobile-runner', 'prewarm': 'true' },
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
              'prewarm': 'true',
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
                `echo "Downloading mobile template for prewarm..." && ` +
                `wget -qO /tmp/project.tar.gz "$DOWNLOAD_URL" && ` +
                `tar -xzf /tmp/project.tar.gz -C /app && ` +
                `rm /tmp/project.tar.gz`
              ],
              env: [{ name: 'DOWNLOAD_URL', value: genericDownloadUrl }],
              volumeMounts: [{ name: 'ephemeral-data', mountPath: '/app' }]
            }],
            containers: [{
              image: dockerImage,
              imagePullPolicy: 'Always', 
              ports: [{ containerPort: 3000 }],
              env: [
                { name: 'PROJECT_ID', value: `prewarm-${uuid}` },
                { name: 'AGENT_SECRET', value: requireLegacyRunnerControlSecret() },
                { name: 'SERVICE_MODE', value: 'mobile' }
              ],
              volumeMounts: [{ name: 'ephemeral-data', mountPath: '/app' }],
              resources: {
                requests: { cpu: '100m', memory: '512Mi', 'ephemeral-storage': '500Mi' },
                limits: { cpu: '1000m', memory: '2Gi', 'ephemeral-storage': '2Gi' }
              },
            }],
            volumes: [{ name: 'ephemeral-data', emptyDir: {} }]
          }
        }
      }
    };

    await (this.k8sApi as any).createNamespacedCustomObject({
      group: 'serving.knative.dev',
      version: 'v1',
      namespace: 'default',
      plural: 'services',
      body: knativePayload
    });
  }
}

export const prewarmManager = new PrewarmManager();
