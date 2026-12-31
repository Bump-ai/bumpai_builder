import {
  CoreV1Api,
  CustomObjectsApi,
  KubeConfig,
  type V1Secret
} from '@kubernetes/client-node';
import { kubernetesRequestOptions } from './RunnerRequestContext.js';

const KNATIVE = { group: 'serving.knative.dev', version: 'v1', plural: 'services' } as const;
const KNATIVE_REVISIONS = { group: 'serving.knative.dev', version: 'v1', plural: 'revisions' } as const;

export function kubernetesStatusCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const candidate = error as { code?: number; statusCode?: number; response?: { statusCode?: number } };
  return candidate.code ?? candidate.statusCode ?? candidate.response?.statusCode;
}

function assertManagedResource(resource: any, runnerId: string): void {
  if (resource?.metadata?.labels?.['builder.example.org/runner-id'] !== runnerId ||
      resource?.metadata?.labels?.['app.kubernetes.io/managed-by'] !== 'bumpai-runner-controller') {
    throw new Error('Refusing to mutate a Kubernetes resource not owned by this runner');
  }
}

export class RunnerKubernetesClient {
  private readonly core: CoreV1Api;
  private readonly custom: CustomObjectsApi;

  constructor(kubeConfig?: KubeConfig) {
    const config = kubeConfig || new KubeConfig();
    if (!kubeConfig) config.loadFromDefault();
    this.core = config.makeApiClient(CoreV1Api);
    this.custom = config.makeApiClient(CustomObjectsApi);
  }

  async ensureSecret(namespace: string, secret: V1Secret, runnerId: string): Promise<void> {
    try {
      await this.core.createNamespacedSecret({ namespace, body: secret }, kubernetesRequestOptions());
      return;
    } catch (error) {
      if (kubernetesStatusCode(error) !== 409) throw error;
    }

    const existing = await this.core.readNamespacedSecret({ namespace, name: secret.metadata?.name || '' }, kubernetesRequestOptions());
    assertManagedResource(existing, runnerId);
  }

  async replaceSecret(namespace: string, secret: V1Secret, runnerId: string): Promise<void> {
    const name = secret.metadata?.name || '';
    let existing;
    try {
      existing = await this.core.readNamespacedSecret({ namespace, name }, kubernetesRequestOptions());
    } catch (error) {
      if (kubernetesStatusCode(error) !== 404) throw error;
      await this.core.createNamespacedSecret({ namespace, body: secret }, kubernetesRequestOptions());
      return;
    }
    assertManagedResource(existing, runnerId);
    secret.metadata = { ...secret.metadata, resourceVersion: existing.metadata?.resourceVersion };
    await this.core.replaceNamespacedSecret({ namespace, name, body: secret }, kubernetesRequestOptions());
  }

  async getSecret(namespace: string, name: string): Promise<V1Secret | null> {
    try {
      return await this.core.readNamespacedSecret({ namespace, name }, kubernetesRequestOptions());
    } catch (error) {
      if (kubernetesStatusCode(error) === 404) return null;
      throw error;
    }
  }

  async deleteSecret(namespace: string, name: string, runnerId: string): Promise<void> {
    try {
      const existing = await this.core.readNamespacedSecret({ namespace, name }, kubernetesRequestOptions());
      assertManagedResource(existing, runnerId);
      await this.core.deleteNamespacedSecret({ namespace, name, gracePeriodSeconds: 0 }, kubernetesRequestOptions());
    } catch (error) {
      if (kubernetesStatusCode(error) !== 404) throw error;
    }
  }

  async ensureService(namespace: string, service: Record<string, any>, runnerId: string): Promise<void> {
    try {
      await this.custom.createNamespacedCustomObject({ namespace, ...KNATIVE, body: service }, kubernetesRequestOptions());
      return;
    } catch (error) {
      if (kubernetesStatusCode(error) !== 409) throw error;
    }

    const existing = await this.getService(namespace, service.metadata.name);
    assertManagedResource(existing, runnerId);
  }

  async replaceService(namespace: string, service: Record<string, any>, runnerId: string): Promise<void> {
    const name = service.metadata.name;
    const existing = await this.getService(namespace, name);
    if (!existing) {
      await this.custom.createNamespacedCustomObject({ namespace, ...KNATIVE, body: service }, kubernetesRequestOptions());
      return;
    }
    assertManagedResource(existing, runnerId);
    await this.custom.patchNamespacedCustomObject({
      namespace,
      name,
      ...KNATIVE,
      body: [
        { op: 'replace', path: '/metadata/labels', value: service.metadata.labels },
        { op: 'replace', path: '/spec', value: service.spec }
      ]
    }, kubernetesRequestOptions());
  }

  async listManagedServices(namespace: string): Promise<any[]> {
    const response = await this.custom.listNamespacedCustomObject({
      namespace,
      ...KNATIVE,
      labelSelector: 'app.kubernetes.io/managed-by=bumpai-runner-controller'
    }, kubernetesRequestOptions()) as any;
    return Array.isArray(response?.items) ? response.items : [];
  }

  async listManagedRevisions(namespace: string): Promise<any[]> {
    const response = await this.custom.listNamespacedCustomObject({
      namespace,
      ...KNATIVE_REVISIONS,
      labelSelector: 'app.kubernetes.io/managed-by=bumpai-runner-controller'
    }, kubernetesRequestOptions()) as any;
    return Array.isArray(response?.items) ? response.items : [];
  }

  async listManagedSecrets(namespace: string): Promise<V1Secret[]> {
    const response = await this.core.listNamespacedSecret({
      namespace,
      labelSelector: 'app.kubernetes.io/managed-by=bumpai-runner-controller'
    }, kubernetesRequestOptions());
    return response.items || [];
  }

  async getService(namespace: string, name: string): Promise<any | null> {
    try {
      return await this.custom.getNamespacedCustomObject({ namespace, name, ...KNATIVE }, kubernetesRequestOptions());
    } catch (error) {
      if (kubernetesStatusCode(error) === 404) return null;
      throw error;
    }
  }

  async deleteService(namespace: string, name: string, runnerId: string): Promise<void> {
    try {
      const existing = await this.getService(namespace, name);
      if (!existing) return;
      assertManagedResource(existing, runnerId);
      await this.custom.deleteNamespacedCustomObject({ namespace, name, ...KNATIVE, gracePeriodSeconds: 0 }, kubernetesRequestOptions());
    } catch (error) {
      if (kubernetesStatusCode(error) !== 404) throw error;
    }
  }

  async deleteRevision(namespace: string, name: string, runnerId: string): Promise<void> {
    try {
      const existing = await this.custom.getNamespacedCustomObject({
        namespace,
        name,
        ...KNATIVE_REVISIONS
      }, kubernetesRequestOptions());
      assertManagedResource(existing, runnerId);
      await this.custom.deleteNamespacedCustomObject({
        namespace,
        name,
        ...KNATIVE_REVISIONS,
        gracePeriodSeconds: 0
      }, kubernetesRequestOptions());
    } catch (error) {
      if (kubernetesStatusCode(error) !== 404) throw error;
    }
  }
}
