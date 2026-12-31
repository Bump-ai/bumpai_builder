// File: server/services/vite/ViteKnativeService.ts
import * as k8s from '@kubernetes/client-node';

export class ViteKnativeService {
  private k8sApi: k8s.CustomObjectsApi | null = null;

  private get dockerImage(): string {
    const projectId = process.env.GCP_PROJECT_ID || 'bump-ai-dev';
    const repoName = process.env.GCP_REPO_NAME || 'bumpai-repo';
    return `us-central1-docker.pkg.dev/${projectId}/${repoName}/vite-runner:latest`;
  }

  constructor() {
    try {
      const kc = new k8s.KubeConfig();
      kc.loadFromDefault();
      this.k8sApi = kc.makeApiClient(k8s.CustomObjectsApi);
    } catch (e) {
      console.error('[ViteKnativeService] Failed to load K8s config:', e);
    }
  }

  public getApi(): k8s.CustomObjectsApi | null {
    return this.k8sApi;
  }

  /**
   * Deletes a Knative Service
   */
  async deleteKsvc(serviceName: string): Promise<void> {
    if (!this.k8sApi) return;
    try {
      console.log(`[ViteKnativeService] 🗑️ Deleting KSVC: ${serviceName}`);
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

  /**
   * Creates a Knative Service for cold boot
   */
  async createColdBootKsvc(
    serviceName: string,
    projectId: string,
    userId: string,
    downloadUrl: string,
    agentSecret: string,
    publicUrl: string
  ): Promise<void> {
    if (!this.k8sApi) throw new Error('K8s API not initialized');

    const knativePayload = {
      apiVersion: 'serving.knative.dev/v1',
      kind: 'Service',
      metadata: {
        name: serviceName,
        namespace: 'default',
        labels: { 'app': 'vite-runner', 'project': projectId },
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
                { name: 'USER_ID', value: userId },
                { name: 'NODE_ENV', value: 'development' },
                { name: 'AGENT_SECRET', value: agentSecret },
                { name: 'PUBLIC_URL', value: publicUrl }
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
      await (this.k8sApi as any).createNamespacedCustomObject({
        group: 'serving.knative.dev',
        version: 'v1',
        namespace: 'default',
        plural: 'services',
        body: knativePayload
      });
    } catch (e: any) {
      const code = e.response?.statusCode || Number(e.code) || 0;
      if (code !== 409) throw e;
      console.log(`[ViteKnativeService] Service ${serviceName} already exists.`);
    }
  }

  /**
   * Generates download URL for project zip
   */
  generateDownloadUrl(projectId: string, agentSecret: string): string {
    const protocol = process.env.DOMAIN_NAME ? 'https' : 'http';
    const mainAppHost = process.env.NODE_ENV === 'production'
      ? (process.env.DOMAIN_NAME || 'devbuilder.example.com')
      : 'host.docker.internal:3001';
    return `${protocol}://${mainAppHost}/api/internal/project-zip/${projectId}?secret=${agentSecret}`;
  }

  /**
   * Generates public URL for project
   */
  generatePublicUrl(serviceName: string): string {
    const devDomain = process.env.DEV_SERVER_DOMAIN || 'devbuilder.example.com';
    const protocol = process.env.DOMAIN_NAME ? 'https' : 'http';
    return `${protocol}://${serviceName}.${devDomain}`;
  }

  /**
   * Generates internal cluster URL
   */
  generateInternalUrl(serviceName: string): string {
    return `http://${serviceName}.default.svc.cluster.local`;
  }
}

export const viteKnativeService = new ViteKnativeService();
