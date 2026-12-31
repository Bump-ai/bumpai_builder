import { randomBytes, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import type { V1Secret } from '@kubernetes/client-node';
import RunnerInstance, { type IRunnerInstance } from '../../models/RunnerInstance.mongoose.js';
import { RunnerCredentialService } from './RunnerCredentialService.js';
import { releaseRunnerCapacity, reserveRunnerCapacity } from './RunnerCapacityPolicy.js';
import { RunnerKubernetesClient } from './RunnerKubernetesClient.js';
import { buildRunnerSecret, buildRunnerService, type RunnerSpecInput } from './RunnerSpecBuilder.js';
import { transitionRunner } from './RunnerRepository.js';
import type { RunnerEnvironment, RunnerPoolClass } from './RunnerTypes.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import RunnerRequest from '../../models/RunnerRequest.mongoose.js';
import type { VerifiedCheckpoint } from '../checkpoints/create.js';
import { runnerPrivateBaseUrl } from './RunnerInternalUrl.js';
import { runnerRequestSignal } from './RunnerRequestContext.js';

export interface RunnerProvisionerConfig {
  environment: RunnerEnvironment;
  namespace: string;
  imageRepository: string;
  imageDigest: string;
  templateVersion: string;
  templateDigest: string;
  agentVersion: string;
  restoreBucket: string;
  minimumFreeDiskBytes?: number;
}

interface AgentHealth {
  threadCount?: number | null;
  status?: string;
  vite?: string;
  runnerId?: string;
  leaseVersion?: string;
  projectId?: string;
  bootId?: string;
  agentVersion?: string;
  imageDigest?: string;
  templateVersion?: string;
  templateDigest?: string;
  filesystem?: { templateReady?: boolean; freeDiskBytes?: number };
}

function secretName(serviceName: string): string {
  return `${serviceName}-control`;
}

export function runnerServiceReadiness(service: any): 'ready' | 'pending' | 'failed' {
  const condition = service?.status?.conditions?.find((item: any) => item.type === 'Ready');
  if (condition?.status === 'True') return 'ready';
  if (
    condition?.status === 'False' &&
    (/failed$/i.test(condition.reason || '') || /initial scale was never achieved/i.test(condition.message || ''))
  ) return 'failed';
  return 'pending';
}

function serviceReady(service: any): boolean {
  return runnerServiceReadiness(service) === 'ready';
}

function errorCode(error: unknown): string {
  if (error instanceof Error && /timeout/i.test(error.message)) return 'K8S_TIMEOUT';
  return 'PROVISION_FAILED';
}

export class RunnerProvisioner {
  constructor(
    private readonly config: RunnerProvisionerConfig,
    private readonly kubernetes = new RunnerKubernetesClient(),
    private readonly credentials = new RunnerCredentialService()
  ) {}

  async provisionWarmRunner(poolClass: RunnerPoolClass = 'stable'): Promise<IRunnerInstance | null> {
    if (!await reserveRunnerCapacity(this.config.environment)) return null;

    const runnerId = randomUUID();
    const suffix = runnerId.replace(/-/g, '').slice(0, 24);
    const serviceName = `runner-${suffix}`;
    const controlSecretName = secretName(serviceName);
    const leaseVersion = 1;
    const plaintext = this.credentials.generateCredential();
    const encrypted = this.credentials.encrypt(plaintext, {
      environment: this.config.environment,
      runnerId,
      leaseVersion
    });

    let runner: IRunnerInstance;
    try {
      runner = await RunnerInstance.create({
        runnerId,
        environment: this.config.environment,
        runnerType: 'vite',
        state: 'PROVISIONING',
        poolClass,
        serviceName,
        namespace: this.config.namespace,
        leaseVersion,
        ...encrypted,
        imageDigest: this.config.imageDigest,
        templateVersion: this.config.templateVersion,
        templateDigest: this.config.templateDigest,
        agentVersion: this.config.agentVersion,
        capacityReservationActive: true
      });
    } catch (error) {
      await releaseRunnerCapacity(this.config.environment);
      throw error;
    }

    const specInput = this.specInput(runner, undefined, plaintext);
    try {
      await this.kubernetes.ensureSecret(
        runner.namespace,
        buildRunnerSecret(specInput, plaintext) as V1Secret,
        runner.runnerId
      );
      await this.kubernetes.ensureService(runner.namespace, buildRunnerService(specInput), runner.runnerId);
      return await transitionRunner(
        runner.runnerId,
        runner.environment,
        'PROVISIONING',
        runner.leaseVersion,
        'WARMING',
        { warmingAt: new Date() }
      );
    } catch (error) {
      await RunnerInstance.updateOne(
        { _id: runner._id, state: 'PROVISIONING' },
        {
          $set: {
            state: 'FAILED',
            lastErrorCode: errorCode(error),
            lastErrorMessage: 'Runner provisioning failed; reconciliation required'
          },
          $inc: { retryCount: 1 }
        }
      );
      throw error;
    }
  }

  async markReadyIfVerified(runnerId: string): Promise<boolean> {
    const runner = await RunnerInstance.findOne({
      runnerId,
      environment: this.config.environment,
      state: { $in: ['WARMING', 'CLAIMING'] }
    }).select('+credentialCiphertext +credentialIv +credentialTag +credentialKeyVersion');
    if (!runner) return false;

    const service = await this.kubernetes.getService(runner.namespace, runner.serviceName);
    const readiness = runnerServiceReadiness(service);
    if (readiness === 'failed') throw new Error('Runner Knative revision failed before readiness');
    if (readiness !== 'ready') return false;
    const readyRevision = service?.status?.latestReadyRevisionName;
    if (!readyRevision) return false;
    const health = await this.authenticatedHealth(
      runner,
      readyRevision,
      runner.state === 'CLAIMING' && runner.leaseVersion === 1
    );
    if (!health) return false;

    if (runner.state === 'WARMING') {
      await transitionRunner(
        runner.runnerId,
        runner.environment,
        'WARMING',
        runner.leaseVersion,
        'READY',
        {
          readyAt: new Date(),
          lastHealthAt: new Date(),
          bootId: health.bootId,
          revisionName: readyRevision
        }
      );
    } else {
      await transitionRunner(
        runner.runnerId,
        runner.environment,
        'CLAIMING',
        runner.leaseVersion,
        'RESTORING',
        {
          lastHealthAt: new Date(),
          bootId: health.bootId,
          revisionName: readyRevision,
          restoreNonce: randomBytes(32).toString('base64url')
        }
      );
    }
    return true;
  }

  async inspectProjectRunner(runnerId: string): Promise<{
    health: AgentHealth | null;
    serviceExists: boolean;
    secretExists: boolean;
  }> {
    const runner = await RunnerInstance.findOne({
      runnerId,
      environment: this.config.environment,
      state: { $in: ['ACTIVE', 'IDLE'] }
    }).select('+credentialCiphertext +credentialIv +credentialTag +credentialKeyVersion');
    if (!runner) return { health: null, serviceExists: false, secretExists: false };
    const [service, secret] = await Promise.all([
      this.kubernetes.getService(runner.namespace, runner.serviceName),
      this.kubernetes.getSecret(runner.namespace, secretName(runner.serviceName))
    ]);
    // Read the raw authenticated identity even when an in-place runner process
    // restarted and lost its in-memory project binding. The reconciler must be
    // able to observe that mismatch and rotate/restore a clean revision.
    const health = serviceReady(service) && secret
      ? await this.authenticatedHealth(runner, runner.revisionName, true)
      : null;
    if (health && (!runner.projectId || health.projectId === runner.projectId.toString())) {
      await this.setTrafficAllowedForRunner(runner, true);
    }
    return { health, serviceExists: Boolean(service), secretExists: Boolean(secret) };
  }

  async setTrafficAllowed(runnerId: string, allowed: boolean): Promise<boolean> {
    const runner = await RunnerInstance.findOne({
      runnerId,
      environment: this.config.environment,
      state: allowed ? { $in: ['ACTIVE', 'IDLE'] } : { $in: ['DRAINING', 'FAILED'] }
    }).select('+credentialCiphertext +credentialIv +credentialTag +credentialKeyVersion');
    if (!runner) return false;
    const service = await this.kubernetes.getService(runner.namespace, runner.serviceName);
    if (!service) return !allowed;
    return this.setTrafficAllowedForRunner(runner, allowed);
  }

  async removeOrphanedKubernetesResources(liveRunnerIds: Set<string>): Promise<number> {
    const [services, secrets] = await Promise.all([
      this.kubernetes.listManagedServices(this.config.namespace),
      this.kubernetes.listManagedSecrets(this.config.namespace)
    ]);
    let removed = 0;
    for (const service of services) {
      const runnerId = service?.metadata?.labels?.['builder.example.org/runner-id'];
      const name = service?.metadata?.name;
      if (runnerId && name && !liveRunnerIds.has(runnerId)) {
        await this.kubernetes.deleteService(this.config.namespace, name, runnerId);
        removed += 1;
      }
    }
    for (const secret of secrets) {
      const runnerId = secret.metadata?.labels?.['builder.example.org/runner-id'];
      const name = secret.metadata?.name;
      if (runnerId && name && !liveRunnerIds.has(runnerId)) {
        await this.kubernetes.deleteSecret(this.config.namespace, name, runnerId);
        removed += 1;
      }
    }
    return removed;
  }

  async removeSupersededRevisions(
    runners: Array<{ runnerId: string; revisionName?: string | null }>
  ): Promise<number> {
    const [services, revisions] = await Promise.all([
      this.kubernetes.listManagedServices(this.config.namespace),
      this.kubernetes.listManagedRevisions(this.config.namespace)
    ]);
    const runnerById = new Map(runners.map((runner) => [runner.runnerId, runner]));
    const serviceByRunnerId = new Map(
      services.map((service) => [service?.metadata?.labels?.['builder.example.org/runner-id'], service])
    );
    let removed = 0;

    for (const revision of revisions) {
      const runnerId = revision?.metadata?.labels?.['builder.example.org/runner-id'];
      const revisionName = revision?.metadata?.name;
      const runner = runnerById.get(runnerId);
      const service = serviceByRunnerId.get(runnerId);
      if (!runnerId || !revisionName || !runner || !service) continue;

      const retained = new Set([
        runner.revisionName,
        service?.status?.latestCreatedRevisionName,
        service?.status?.latestReadyRevisionName
      ].filter(Boolean));
      if (retained.has(revisionName)) continue;

      await this.kubernetes.deleteRevision(this.config.namespace, revisionName, runnerId);
      removed += 1;
    }
    return removed;
  }

  async rotateClaimedRunner(runnerId: string): Promise<void> {
    const runner = await RunnerInstance.findOne({
      runnerId,
      environment: this.config.environment,
      state: 'CLAIMING'
    });
    if (!runner) throw new Error('Claimed runner was not found');

    const plaintext = this.credentials.generateCredential();
    const encrypted = this.credentials.encrypt(plaintext, {
      environment: runner.environment,
      runnerId: runner.runnerId,
      leaseVersion: runner.leaseVersion
    });
    const updated = await RunnerInstance.findOneAndUpdate(
      { _id: runner._id, state: 'CLAIMING', leaseVersion: runner.leaseVersion },
      { $set: encrypted, $unset: { claimPreparedAt: 1 } },
      { new: true, runValidators: true }
    );
    if (!updated) throw new Error('Claim credential rotation lost lease fence');

    const specInput = this.specInput(updated, updated.projectId?.toString(), plaintext);
    await this.kubernetes.replaceSecret(
      updated.namespace,
      buildRunnerSecret(specInput, plaintext) as V1Secret,
      updated.runnerId
    );
    await this.kubernetes.replaceService(updated.namespace, buildRunnerService(specInput), updated.runnerId);
    const prepared = await RunnerInstance.updateOne(
      { _id: updated._id, state: 'CLAIMING', leaseVersion: updated.leaseVersion },
      { $set: { claimPreparedAt: new Date() } }
    );
    if (prepared.modifiedCount !== 1) throw new Error('Claim preparation lost its runner lease fence');
  }

  async terminateDisposableRunner(runnerId: string, reason: string): Promise<void> {
    let runner = await RunnerInstance.findOne({ runnerId, environment: this.config.environment });
    if (!runner || runner.state === 'TERMINATED') return;
    if (runner.projectId && runner.state !== 'FAILED') throw new Error('Project-owned runner requires checkpointed drain');

    if (runner.state !== 'DRAINING') {
      runner = await transitionRunner(
        runner.runnerId,
        runner.environment,
        runner.state,
        runner.leaseVersion,
        'DRAINING',
        { drainStartedAt: new Date(), terminationReason: reason.slice(0, 160) }
      );
    }
    await this.kubernetes.deleteService(runner.namespace, runner.serviceName, runner.runnerId);
    await this.kubernetes.deleteSecret(runner.namespace, secretName(runner.serviceName), runner.runnerId);
    const terminated = await transitionRunner(
      runner.runnerId,
      runner.environment,
      'DRAINING',
      runner.leaseVersion,
      'TERMINATED',
      { terminatedAt: new Date(), capacityReservationActive: false }
    );
    if (!terminated.capacityReservationActive) await releaseRunnerCapacity(runner.environment);
  }

  async terminateCheckpointedRunner(
    runnerId: string,
    checkpoint: VerifiedCheckpoint,
    reason: string,
    requirePostDrainCheckpoint = true
  ): Promise<{ sessionId: string; requestId: string; state: 'none' | 'queued' }> {
    const runner = await RunnerInstance.findOne({
      runnerId,
      environment: this.config.environment,
      state: 'DRAINING'
    });
    if (!runner?.projectId || !runner.runnerRequestId) throw new Error('Checkpointed drain runner ownership is missing');

    const [project, request] = await Promise.all([
      ProjectMetadata.findById(runner.projectId),
      RunnerRequest.findById(runner.runnerRequestId)
    ]);
    if (!project || !request) throw new Error('Checkpointed drain metadata is missing');
    if (project.lastCheckpointId !== checkpoint.checkpointId ||
        project.checkpointGeneration !== checkpoint.generation ||
        project.checkpointChecksum !== checkpoint.checksum ||
        project.checkpointSizeBytes !== checkpoint.sizeBytes ||
        project.checkpointManifestGeneration !== checkpoint.manifestGeneration ||
        !project.lastCheckpointAt || !runner.drainStartedAt ||
        (requirePostDrainCheckpoint && project.lastCheckpointAt < runner.drainStartedAt)) {
      throw new Error('Refusing to terminate a project runner without a post-drain verified checkpoint');
    }

    await this.kubernetes.deleteService(runner.namespace, runner.serviceName, runner.runnerId);
    await this.kubernetes.deleteSecret(runner.namespace, secretName(runner.serviceName), runner.runnerId);

    const session = await mongoose.startSession();
    let nextState: 'none' | 'queued' = 'none';
    try {
      await session.withTransaction(async () => {
        await transitionRunner(
          runner.runnerId,
          runner.environment,
          'DRAINING',
          runner.leaseVersion,
          'TERMINATED',
          {
            terminatedAt: new Date(),
            terminationReason: reason.slice(0, 160),
            capacityReservationActive: false
          },
          undefined,
          session
        );
        const requestResult = await RunnerRequest.updateOne(
          { _id: request._id, assignedRunnerId: runner.runnerId, state: { $in: ['ALLOCATING', 'READY'] } },
          { $set: { state: 'CANCELLED', expiresAt: new Date(Date.now() + 60 * 60 * 1000) } },
          { session }
        );
        if (requestResult.modifiedCount !== 1) {
          const recycledRequest = await RunnerRequest.exists({
            _id: request._id,
            state: 'QUEUED',
            assignedRunnerId: { $exists: false }
          }).session(session);
          if (!recycledRequest) throw new Error('Runner request drain completion lost its fence');
          nextState = 'queued';
        }

        const projectResult = await ProjectMetadata.updateOne(
          {
            _id: project._id,
            activeRunnerId: runner.runnerId,
            runnerLeaseVersion: runner.leaseVersion
          },
          {
            $set: { runnerStatus: nextState, lastRunnerActivityAt: new Date() },
            $unset: { activeRunnerId: 1, runnerLeaseVersion: 1, directCodeBatch: 1 }
          },
          { session }
        );
        if (projectResult.modifiedCount !== 1) throw new Error('Project drain completion lost its lease fence');
      });
    } finally {
      await session.endSession();
    }
    await releaseRunnerCapacity(runner.environment);
    return { sessionId: request.sessionId, requestId: request.requestId, state: nextState };
  }

  async terminateDeletedProjectRunner(runnerId: string): Promise<void> {
    const runner = await RunnerInstance.findOne({
      runnerId,
      environment: this.config.environment,
      state: 'DRAINING',
      terminationReason: 'project-deleted'
    });
    if (!runner?.projectId) return;

    await this.kubernetes.deleteService(runner.namespace, runner.serviceName, runner.runnerId);
    await this.kubernetes.deleteSecret(runner.namespace, secretName(runner.serviceName), runner.runnerId);

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await transitionRunner(
          runner.runnerId,
          runner.environment,
          'DRAINING',
          runner.leaseVersion,
          'TERMINATED',
          {
            terminatedAt: new Date(),
            terminationReason: 'project-deleted',
            capacityReservationActive: false
          },
          undefined,
          session
        );
        if (runner.runnerRequestId) {
          await RunnerRequest.updateOne(
            { _id: runner.runnerRequestId },
            { $set: { state: 'CANCELLED', expiresAt: new Date(Date.now() + 60 * 60 * 1000) } },
            { session }
          );
        }
        await ProjectMetadata.updateOne(
          { _id: runner.projectId, activeRunnerId: runner.runnerId, runnerLeaseVersion: runner.leaseVersion },
          {
            $set: { runnerStatus: 'none', lastRunnerActivityAt: new Date() },
            $unset: { activeRunnerId: 1, runnerLeaseVersion: 1 }
          },
          { session }
        );
      });
    } finally {
      await session.endSession();
    }
    await releaseRunnerCapacity(runner.environment);
  }

  private specInput(runner: IRunnerInstance, projectId: string | undefined, credential: string): RunnerSpecInput {
    return {
      runnerId: runner.runnerId,
      namespace: runner.namespace,
      serviceName: runner.serviceName,
      secretName: secretName(runner.serviceName),
      imageRepository: this.config.imageRepository,
      imageDigest: runner.imageDigest,
      templateVersion: runner.templateVersion,
      templateDigest: runner.templateDigest,
      agentVersion: runner.agentVersion,
      leaseVersion: runner.leaseVersion,
      environment: runner.environment,
      projectId,
      restoreBucket: this.config.restoreBucket,
      poolClass: runner.poolClass,
      gatewayPublicKey: this.credentials.deriveGatewayPublicKey(credential)
    };
  }

  private async authenticatedHealth(
    runner: IRunnerInstance,
    revisionName: string | null | undefined = runner.revisionName,
    allowUnboundProject = false
  ): Promise<AgentHealth | null> {
    const credential = this.credentials.decrypt({
      credentialCiphertext: runner.credentialCiphertext,
      credentialIv: runner.credentialIv,
      credentialTag: runner.credentialTag,
      credentialKeyVersion: runner.credentialKeyVersion
    }, {
      environment: runner.environment,
      runnerId: runner.runnerId,
      leaseVersion: runner.leaseVersion
    });

    const response = await fetch(`${runnerPrivateBaseUrl(runner.namespace, revisionName)}/_agent/health`, {
      headers: {
        'x-agent-secret': credential,
        'x-runner-id': runner.runnerId,
        'x-runner-lease-version': String(runner.leaseVersion)
      },
      signal: runnerRequestSignal(5000)
    });
    if (!response.ok) return null;
    const health = await response.json() as AgentHealth;
    const minimumFree = this.config.minimumFreeDiskBytes ?? 1024 * 1024 * 1024;
    if (
      health.status !== 'ok' ||
      health.vite !== 'running' ||
      health.runnerId !== runner.runnerId ||
      health.leaseVersion !== String(runner.leaseVersion) ||
      health.imageDigest !== runner.imageDigest ||
      health.templateVersion !== runner.templateVersion ||
      health.templateDigest !== runner.templateDigest ||
      health.agentVersion !== runner.agentVersion ||
      !health.bootId ||
      health.filesystem?.templateReady !== true ||
      (health.filesystem?.freeDiskBytes || 0) < minimumFree ||
      (runner.projectId && !allowUnboundProject && health.projectId !== runner.projectId.toString())
    ) return null;
    return health;
  }

  private async setTrafficAllowedForRunner(runner: IRunnerInstance, allowed: boolean): Promise<boolean> {
    const credential = this.credentials.decrypt({
      credentialCiphertext: runner.credentialCiphertext,
      credentialIv: runner.credentialIv,
      credentialTag: runner.credentialTag,
      credentialKeyVersion: runner.credentialKeyVersion
    }, {
      environment: runner.environment,
      runnerId: runner.runnerId,
      leaseVersion: runner.leaseVersion
    });
    const response = await fetch(
      `${runnerPrivateBaseUrl(runner.namespace, runner.revisionName)}/_agent/gateway/traffic`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-agent-secret': credential,
          'x-runner-id': runner.runnerId,
          'x-runner-lease-version': String(runner.leaseVersion)
        },
        body: JSON.stringify({ allowed }),
        signal: runnerRequestSignal(5000)
      }
    );
    if (!response.ok) return false;
    const result = await response.json() as { success?: boolean; allowed?: boolean };
    return result.success === true && result.allowed === allowed;
  }
}
