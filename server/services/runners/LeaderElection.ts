import {
  CoordinationV1Api,
  KubeConfig,
  type V1Lease,
  type V1MicroTime
} from '@kubernetes/client-node';
import { kubernetesRequestOptions, RUNNER_LEASE_REQUEST_TIMEOUT_MS } from './RunnerRequestContext.js';

export interface LeaseStore {
  read(namespace: string, name: string, signal?: AbortSignal): Promise<V1Lease | null>;
  create(namespace: string, lease: V1Lease, signal?: AbortSignal): Promise<void>;
  replace(namespace: string, name: string, lease: V1Lease, signal?: AbortSignal): Promise<void>;
}

function statusCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const candidate = error as { code?: number; statusCode?: number; response?: { statusCode?: number } };
  return candidate.code ?? candidate.statusCode ?? candidate.response?.statusCode;
}

export class KubernetesLeaseStore implements LeaseStore {
  private readonly api: CoordinationV1Api;

  constructor(kubeConfig?: KubeConfig) {
    const config = kubeConfig || new KubeConfig();
    if (!kubeConfig) config.loadFromDefault();
    this.api = config.makeApiClient(CoordinationV1Api);
  }

  async read(namespace: string, name: string, signal?: AbortSignal): Promise<V1Lease | null> {
    try {
      return await this.api.readNamespacedLease({ namespace, name }, kubernetesRequestOptions(RUNNER_LEASE_REQUEST_TIMEOUT_MS, signal));
    } catch (error) {
      if (statusCode(error) === 404) return null;
      throw error;
    }
  }

  async create(namespace: string, lease: V1Lease, signal?: AbortSignal): Promise<void> {
    await this.api.createNamespacedLease({ namespace, body: lease }, kubernetesRequestOptions(RUNNER_LEASE_REQUEST_TIMEOUT_MS, signal));
  }

  async replace(namespace: string, name: string, lease: V1Lease, signal?: AbortSignal): Promise<void> {
    await this.api.replaceNamespacedLease({ namespace, name, body: lease }, kubernetesRequestOptions(RUNNER_LEASE_REQUEST_TIMEOUT_MS, signal));
  }
}

export interface LeaderElectionOptions {
  namespace: string;
  leaseName: string;
  identity: string;
  leaseDurationSeconds?: number;
  renewDeadlineSeconds?: number;
  retryPeriodMs?: number;
  onStartedLeading?: () => void | Promise<void>;
  onStoppedLeading?: () => void | Promise<void>;
}

function leaseTime(value: unknown): number {
  if (!value) return 0;
  const parsed = new Date(value as string | number | Date).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function microTime(value: Date): V1MicroTime {
  // Kubernetes Lease fields use RFC3339 MicroTime and require six fractional digits.
  // JavaScript Date#toISOString emits only milliseconds, which the API rejects.
  return value.toISOString().replace(/(\.\d{3})Z$/, '$1000Z') as unknown as V1MicroTime;
}

export class LeaderElector {
  private leader = false;
  private stopped = false;
  private lastSuccessfulRenew = 0;
  private lastSuccessfulContact = 0;
  private loopPromise?: Promise<void>;
  private renewTimer?: NodeJS.Timeout;
  private activeRequest?: AbortController;

  readonly leaseDurationSeconds: number;
  readonly renewDeadlineSeconds: number;
  readonly retryPeriodMs: number;

  constructor(private readonly store: LeaseStore, private readonly options: LeaderElectionOptions) {
    this.leaseDurationSeconds = options.leaseDurationSeconds ?? 15;
    this.renewDeadlineSeconds = options.renewDeadlineSeconds ?? 5;
    this.retryPeriodMs = options.retryPeriodMs ?? 1000;
    if (!options.identity || !options.namespace || !options.leaseName) throw new Error('Leader election identity and lease location are required');
    if (this.renewDeadlineSeconds >= this.leaseDurationSeconds) throw new Error('Renew deadline must be shorter than lease duration');
    if (!Number.isFinite(this.leaseDurationSeconds) || !Number.isFinite(this.renewDeadlineSeconds) ||
        !Number.isFinite(this.retryPeriodMs) || this.renewDeadlineSeconds <= 0 || this.retryPeriodMs <= 0 ||
        this.retryPeriodMs >= this.renewDeadlineSeconds * 1000) {
      throw new Error('Lease timings must be positive and retry period must be shorter than the renew deadline');
    }
  }

  isLeader(): boolean {
    // Also fence callers after an event-loop pause, before the watchdog runs.
    if (this.leader && Date.now() - this.lastSuccessfulRenew >= this.renewDeadlineSeconds * 1000) {
      void this.becomeFollower().catch(() => console.error('[RunnerController] Leadership loss callback failed'));
    }
    return this.leader;
  }

  isReady(nowMs = Date.now()): boolean {
    return this.lastSuccessfulContact > 0 &&
      nowMs - this.lastSuccessfulContact <= Math.max(this.leaseDurationSeconds * 1000, this.retryPeriodMs * 3);
  }

  async tick(): Promise<boolean> {
    if (this.stopped) return false;
    if (this.activeRequest) throw new Error('Leader election tick already in progress');
    this.isLeader();
    const request = new AbortController();
    this.activeRequest = request;
    try {
      const existing = await this.store.read(this.options.namespace, this.options.leaseName, request.signal);
      request.signal.throwIfAborted();
      // Use the clock after the read. A delayed response must not renew an old timestamp.
      const now = new Date();
      const nowMs = now.getTime();
      this.lastSuccessfulContact = nowMs;
      if (!existing) {
        const lease: V1Lease = {
          apiVersion: 'coordination.k8s.io/v1',
          kind: 'Lease',
          metadata: { name: this.options.leaseName, namespace: this.options.namespace },
          spec: {
            holderIdentity: this.options.identity,
            leaseDurationSeconds: this.leaseDurationSeconds,
            acquireTime: microTime(now),
            renewTime: microTime(now),
            leaseTransitions: 0
          }
        };
        await this.store.create(this.options.namespace, lease, request.signal);
        request.signal.throwIfAborted();
        if (Date.now() - nowMs >= this.renewDeadlineSeconds * 1000) return false;
        this.lastSuccessfulContact = Date.now();
        await this.becomeLeader(nowMs);
        return true;
      }

      const holder = existing.spec?.holderIdentity;
      const renewAt = leaseTime(existing.spec?.renewTime);
      const durationMs = (existing.spec?.leaseDurationSeconds || this.leaseDurationSeconds) * 1000;
      const expired = renewAt === 0 || nowMs - renewAt > durationMs;

      if (holder !== this.options.identity && !expired) {
        await this.becomeFollower();
        return false;
      }

      const acquiring = holder !== this.options.identity;
      const next: V1Lease = {
        ...existing,
        spec: {
          ...existing.spec,
          holderIdentity: this.options.identity,
          leaseDurationSeconds: this.leaseDurationSeconds,
          acquireTime: acquiring ? microTime(now) : existing.spec?.acquireTime,
          renewTime: microTime(now),
          leaseTransitions: (existing.spec?.leaseTransitions || 0) + (acquiring ? 1 : 0)
        }
      };
      await this.store.replace(this.options.namespace, this.options.leaseName, next, request.signal);
      request.signal.throwIfAborted();
      if (Date.now() - nowMs >= this.renewDeadlineSeconds * 1000) {
        await this.becomeFollower();
        return false;
      }
      this.lastSuccessfulContact = Date.now();
      await this.becomeLeader(nowMs);
      return true;
    } catch (error) {
      if (this.leader && Date.now() - this.lastSuccessfulRenew >= this.renewDeadlineSeconds * 1000) {
        await this.becomeFollower();
      }
      throw error;
    } finally {
      this.activeRequest = undefined;
    }
  }

  start(): void {
    if (this.loopPromise) return;
    this.stopped = false;
    this.loopPromise = this.runLoop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.activeRequest?.abort(new Error('Runner controller stopped'));
    await this.becomeFollower();
    await this.loopPromise;
    this.loopPromise = undefined;
  }

  private async runLoop(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.tick();
      } catch (error) {
        console.error('[RunnerController] Leader election tick failed:', statusCode(error) || 'unavailable');
      }
      if (!this.stopped) await new Promise((resolve) => setTimeout(resolve, this.retryPeriodMs));
    }
  }

  private async becomeLeader(nowMs: number): Promise<void> {
    this.lastSuccessfulRenew = nowMs;
    if (this.renewTimer) clearTimeout(this.renewTimer);
    this.renewTimer = setTimeout(() => {
      void this.becomeFollower().catch(() => console.error('[RunnerController] Leadership loss callback failed'));
    }, Math.max(0, nowMs + this.renewDeadlineSeconds * 1000 - Date.now()));
    this.renewTimer.unref?.();
    if (this.leader) return;
    this.leader = true;
    await this.options.onStartedLeading?.();
  }

  private async becomeFollower(): Promise<void> {
    if (this.renewTimer) clearTimeout(this.renewTimer);
    this.renewTimer = undefined;
    if (!this.leader) return;
    this.leader = false;
    this.activeRequest?.abort(new Error('Runner controller leadership expired or was lost'));
    await this.options.onStoppedLeading?.();
  }
}
