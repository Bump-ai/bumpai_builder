import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { deriveGatewayPublicKey } from '../agent/security.js';
import { isLocalMode } from './config.js';

const execFileAsync = promisify(execFile);
const OBJECT_ID = /^[a-f\d]{24}$/i;

export interface LocalRestoreArtifact {
  downloadUrl: string;
  generation: string;
  checksum: string;
}

export interface LocalRunnerConnection {
  baseUrl: string;
  publicUrl: string;
  headers: Record<string, string>;
  runnerId: string;
  leaseVersion: number;
}

interface RunnerRecord {
  schemaVersion: 1;
  aiProjectId: string;
  projectId: string;
  runnerId: string;
  leaseVersion: number;
  credential: string;
  gateway: string;
  agent: string;
  port: number;
  bootId?: string;
}

interface AgentHealth {
  status?: string;
  vite?: string;
  runnerId?: string;
  leaseVersion?: string;
  projectId?: string;
  bootId?: string;
}

function localDirectory(): string {
  return path.resolve(process.env.BUMP_LOCAL_DATA_DIR || '.local/data', 'runners');
}

function ownerLabel(): string {
  return createHash('sha256').update(localDirectory()).digest('hex').slice(0, 10);
}

function validateProjectId(projectId: string): void {
  if (!isLocalMode()) throw new Error('The Docker runner is available only in explicit local mode');
  if (!OBJECT_ID.test(projectId)) throw new Error('Invalid local runner project ID');
}

async function docker(args: string[], timeout = 30_000): Promise<string> {
  try {
    const result = await execFileAsync(process.env.BUMP_LOCAL_DOCKER_COMMAND || 'docker', args, {
      timeout,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
    });
    return result.stdout.trim();
  } catch (error: any) {
    // Commands contain only container configuration. Credentials are passed in a
    // private mounted file, never in a command argument or process environment.
    const detail = typeof error.stderr === 'string' ? error.stderr.trim().slice(-1200) : '';
    throw new Error(`Local Docker operation failed${detail ? `: ${detail}` : '. Start Docker and run npm run dev:local.'}`);
  }
}

function connection(record: RunnerRecord): LocalRunnerConnection {
  const baseUrl = `http://127.0.0.1:${record.port}`;
  return {
    baseUrl,
    publicUrl: baseUrl,
    runnerId: record.runnerId,
    leaseVersion: record.leaseVersion,
    headers: {
      'x-agent-secret': record.credential,
      'x-runner-id': record.runnerId,
      'x-runner-lease-version': String(record.leaseVersion),
    },
  };
}

/**
 * A host-side supervisor for the same gateway/agent pair used by Runner V2.
 * Only this trusted process talks to Docker. Generated projects get an isolated
 * container filesystem and share only a network namespace with their gateway.
 */
export class LocalRunnerRuntime {
  private records = new Map<string, RunnerRecord>();
  private starting = new Map<string, Promise<LocalRunnerConnection>>();
  private stopping = new Map<string, Promise<void>>();
  private allocationQueue: Promise<unknown> = Promise.resolve();

  getStatus(projectId: string): 'STOPPED' | 'BOOTING' | 'READY' {
    if (this.starting.has(projectId)) return 'BOOTING';
    return this.records.has(projectId) ? 'READY' : 'STOPPED';
  }

  getProjectUrl(projectId: string): string | null {
    const record = this.records.get(projectId);
    return record?.port ? connection(record).publicUrl : null;
  }

  async ensureReady(projectId: string): Promise<LocalRunnerConnection> {
    validateProjectId(projectId);
    const pending = this.starting.get(projectId);
    if (pending) return pending;
    const task = this.ensureProject(projectId);
    this.starting.set(projectId, task);
    try {
      return await task;
    } finally {
      this.starting.delete(projectId);
    }
  }

  async getControlIdentity(projectId: string): Promise<LocalRunnerConnection> {
    validateProjectId(projectId);
    const pending = this.starting.get(projectId);
    if (pending) return pending;
    // Checkpointing during a drain still needs the current authenticated agent.
    const record = this.records.get(projectId);
    if (record) return connection(record);
    return this.ensureReady(projectId);
  }

  async checkHealth(projectId: string): Promise<boolean> {
    const record = this.records.get(projectId);
    if (!record) return false;
    try {
      const health = await this.health(record);
      return health.status === 'ok' && health.vite === 'running' && health.bootId === record.bootId;
    } catch {
      return false;
    }
  }

  async restore(projectId: string, artifact: LocalRestoreArtifact): Promise<void> {
    validateProjectId(projectId);
    await this.ensureReady(projectId);
    const record = this.records.get(projectId)!;
    await this.setTraffic(record, false);
    await this.restoreRecord(record, artifact);
    await this.setTraffic(record, true);
  }

  async stop(projectId: string, options: { checkpoint?: boolean } = {}): Promise<void> {
    validateProjectId(projectId);
    const pending = this.stopping.get(projectId);
    if (pending) return pending;
    const task = this.stopProject(projectId, options.checkpoint !== false);
    this.stopping.set(projectId, task);
    try {
      await task;
    } finally {
      this.stopping.delete(projectId);
    }
  }

  async stopAll(options: { checkpoint?: boolean } = {}): Promise<void> {
    const ids = new Set([...this.records.keys(), ...this.starting.keys()]);
    for (const entry of await fs.readdir(localDirectory()).catch(() => [] as string[])) {
      if (OBJECT_ID.test(entry)) ids.add(entry);
    }
    for (const id of ids) await this.stop(id, options);
  }

  private async ensureProject(projectId: string): Promise<LocalRunnerConnection> {
    const project = await ProjectMetadata.findOne({ aiProjectId: projectId });
    if (!project || project.status === 'deleted') throw new Error('Local runner project was not found');
    let record = this.records.get(projectId) || await this.readRecord(projectId);
    if (record) {
      try {
        const health = await this.health(record);
        if (health.status === 'ok' && health.bootId === record.bootId && health.projectId === project._id.toString()) {
          this.records.set(projectId, record);
          if (health.vite !== 'running') await this.post(record, '/_agent/vite/start', {});
          await this.ensureRepository(record);
          await this.waitForPreview(record);
          await this.bindProject(record);
          await this.setTraffic(record, true);
          return connection(record);
        }
      } catch { /* A dead container is recreated from the durable checkpoint. */ }
    }

    const provision = this.allocationQueue.then(async () => {
      this.records.delete(projectId);
      if (record) await this.removeContainers(record);
      record = await this.createRecord(projectId, project._id.toString(), Math.max(Date.now(), (record?.leaseVersion || 0) + 1));
      this.records.set(projectId, record);
      try {
        const { getLocalProjectRestoreArtifact } = await import('./storage.js');
        const artifact = await getLocalProjectRestoreArtifact(projectId);
        const sourceRevision = await this.restoreRecord(record, artifact);
        await this.bindProject(record, { checkpointId: artifact.checkpointId, sourceRevision });
        await this.setTraffic(record, true);
        await this.persist(record);
        console.log(`[LocalRunner] Ready project ${projectId} at ${connection(record).publicUrl}`);
        return connection(record);
      } catch (error) {
        this.records.delete(projectId);
        await this.removeContainers(record).catch(() => undefined);
        throw error;
      }
    });
    this.allocationQueue = provision.catch(() => undefined);
    return provision;
  }

  private async createRecord(projectId: string, metadataId: string, leaseVersion: number): Promise<RunnerRecord> {
    const image = process.env.BUMP_LOCAL_RUNNER_IMAGE || 'bumpai-local-runner:dev';
    if (!/^[a-zA-Z0-9][a-zA-Z0-9./:@_-]+$/.test(image)) throw new Error('Invalid local runner image');
    await docker(['image', 'inspect', image, '--format', '{{.Id}}']);
    const activeAgents = () => docker(['ps', '-q', '--filter', `label=bumpai.local.owner=${ownerLabel()}`, '--filter', 'label=bumpai.local.role=agent']);
    let active = await activeAgents();
    const maximum = Number(process.env.BUMP_LOCAL_MAX_RUNNERS || '2');
    if (!Number.isInteger(maximum) || maximum < 1 || maximum > 4) throw new Error('BUMP_LOCAL_MAX_RUNNERS must be between 1 and 4');
    if (active.split('\n').filter(Boolean).length >= maximum) {
      await this.releaseIdleRunner(projectId);
      active = await activeAgents();
      if (active.split('\n').filter(Boolean).length >= maximum) {
        throw new Error(`The local limit of ${maximum} active project runners has been reached. Finish an active build or stop a project runner before opening another.`);
      }
    }
    const network = process.env.BUMP_LOCAL_DOCKER_NETWORK || 'bumpai-local';
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(network)) throw new Error('Invalid local Docker network');
    try { await docker(['network', 'inspect', network, '--format', '{{.Id}}']); }
    catch { await docker(['network', 'create', '--label', 'bumpai.local=true', network]); }

    const prefix = `bump-local-${ownerLabel()}-${projectId}`;
    const record: RunnerRecord = {
      schemaVersion: 1, aiProjectId: projectId, projectId: metadataId,
      runnerId: `${prefix}-v${leaseVersion}`, leaseVersion,
      credential: randomBytes(32).toString('base64url'),
      gateway: `${prefix}-gateway`, agent: `${prefix}-agent`, port: 0,
    };
    await this.removeContainers(record);
    const directory = path.join(localDirectory(), projectId);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    await fs.chmod(directory, 0o700);
    const secretFile = path.join(directory, 'agent-secret');
    await fs.chmod(secretFile, 0o600).catch(() => undefined);
    await fs.writeFile(secretFile, record.credential, { mode: 0o444 });
    await fs.chmod(secretFile, 0o444);
    const labels = ['--label', 'bumpai.local=true', '--label', `bumpai.local.owner=${ownerLabel()}`, '--label', `bumpai.local.project=${projectId}`];
    const common = ['--init', '--cap-drop=ALL', '--security-opt=no-new-privileges', ...labels];
    const hostGateway = process.env.BUMP_LOCAL_DOCKER_HOST_GATEWAY_IP;
    const hostMapping = hostGateway ? ['--add-host', `host.docker.internal:${hostGateway}`] : [];
    await docker([
      'run', '-d', '--name', record.gateway, ...common, '--label', 'bumpai.local.role=gateway',
      '--network', network, ...hostMapping, '--publish', '127.0.0.1::3000',
      '--user', '1000:1000', '--read-only', '--tmpfs', '/tmp:rw,nosuid,noexec,size=32m',
      '--memory', '128m', '--cpus', '0.25', '--pids-limit', '64',
      '--mount', `type=bind,source=${secretFile},target=/var/run/secrets/bumpai/agent-secret,readonly`,
      '--env', 'AGENT_INTERNAL_PORT=3001', '--env', `RUNNER_ID=${record.runnerId}`,
      '--env', `RUNNER_LEASE_VERSION=${record.leaseVersion}`, image, 'node', '/agent/gateway.js',
    ]);
    try {
      const ports = JSON.parse(await docker(['inspect', '--format', '{{json .NetworkSettings.Ports}}', record.gateway]));
      record.port = Number(ports['3000/tcp']?.[0]?.HostPort);
      if (!Number.isInteger(record.port) || record.port < 1024 || record.port > 65535) throw new Error('Docker did not allocate a local preview port');
      const artifactOrigin = new URL(process.env.BUMP_LOCAL_ARTIFACT_ORIGIN || 'http://host.docker.internal:3101').origin;
      await docker([
        'run', '-d', '--name', record.agent, ...common, '--label', 'bumpai.local.role=agent',
        '--network', `container:${record.gateway}`, '--user', '2000:2000',
        '--memory', '2g', '--cpus', '1', '--pids-limit', '256', '--shm-size', '256m',
        '--env', 'NODE_ENV=development', '--env', 'BUMP_LOCAL_MODE=true', '--env', 'HOME=/app',
        '--env', 'TMPDIR=/tmp', '--env', 'npm_config_cache=/tmp/npm-cache',
        '--env', 'AGENT_INTERNAL_PORT=3001', '--env', 'AGENT_TRUSTED_GATEWAY=loopback-v1',
        '--env', `AGENT_GATEWAY_PUBLIC_KEY=${deriveGatewayPublicKey(record.credential)}`,
        '--env', `RUNNER_ID=${record.runnerId}`, '--env', `RUNNER_LEASE_VERSION=${record.leaseVersion}`,
        '--env', `RUNNER_PROJECT_ID=${record.projectId}`, '--env', `LOCAL_ARTIFACT_ORIGIN=${artifactOrigin}`,
        '--env', `BUMP_LOCAL_APP_ORIGIN=${process.env.BUMP_LOCAL_APP_ORIGIN}`,
        '--env', `BUMP_LOCAL_AUTH_API_ORIGIN=http://host.docker.internal:${process.env.BUMP_LOCAL_API_PORT || '3101'}`,
        image, '/agent/start-vite.sh',
      ]);
      await this.waitForAgent(record);
      return record;
    } catch (error) {
      await this.removeContainers(record).catch(() => undefined);
      throw error;
    }
  }

  private async releaseIdleRunner(requestedProjectId: string): Promise<void> {
    // Keep active generations and runners still being allocated. An idle runner
    // can be checkpointed and restored when its project is opened again.
    const { activeRequests } = await import('../ai-engine/index.js');
    const { Session } = await import('../models.js');
    const sessions = activeRequests.size
      ? await Session.find({ _id: { $in: [...activeRequests.keys()] } }).select('project').lean()
      : [];
    const busyProjects = new Set(sessions.map((session: any) => String(session.project)));
    const known = new Map(this.records);
    for (const id of await fs.readdir(localDirectory()).catch(() => [] as string[])) {
      if (OBJECT_ID.test(id) && !known.has(id)) {
        const record = await this.readRecord(id);
        if (record) known.set(id, record);
      }
    }
    const eligible = [...known.values()].filter((record) =>
      record.aiProjectId !== requestedProjectId &&
      !busyProjects.has(record.aiProjectId) &&
      !this.starting.has(record.aiProjectId) &&
      !this.stopping.has(record.aiProjectId));
    const candidates: RunnerRecord[] = [];
    for (const record of eligible) {
      // Only running agents count toward BUMP_LOCAL_MAX_RUNNERS. Exited
      // containers can retain uncheckpointed files and must not be evicted
      // merely because their old state file has the earliest activity time.
      const running = await docker(['ps', '-q', '--filter', `name=^/${record.agent}$`, '--filter', `label=bumpai.local.owner=${ownerLabel()}`]);
      if (running) candidates.push(record);
    }
    if (!candidates.length) return;
    const metadata = await ProjectMetadata.find({ aiProjectId: { $in: candidates.map((record) => record.aiProjectId) } })
      .select('aiProjectId lastRunnerActivityAt').lean();
    const lastActivity = new Map(metadata.map((project) => [String(project.aiProjectId), project.lastRunnerActivityAt?.getTime() || 0]));
    candidates.sort((a, b) => (lastActivity.get(a.aiProjectId) || 0) - (lastActivity.get(b.aiProjectId) || 0));
    await this.stop(candidates[0].aiProjectId);
  }

  private async restoreRecord(record: RunnerRecord, artifact: LocalRestoreArtifact): Promise<string | undefined> {
    const health = await this.health(record);
    const result = await this.post(record, '/_agent/project/restore', {
      downloadUrl: artifact.downloadUrl,
      projectId: record.projectId,
      checkpointGeneration: artifact.generation,
      expectedChecksum: artifact.checksum,
      restoreNonce: randomBytes(32).toString('base64url'),
    }, 300_000);
    if (!result.success || result.projectId !== record.projectId || result.bootId !== health.bootId || result.checkpointGeneration !== artifact.generation) {
      throw new Error('Local runner restore failed its project, checkpoint or boot identity check');
    }
    record.bootId = health.bootId;
    await this.ensureRepository(record);
    await this.waitForPreview(record);
    await this.persist(record);
    return typeof result.checkpointSourceRevision === 'string' && /^[a-f0-9]{64}$/.test(result.checkpointSourceRevision)
      ? result.checkpointSourceRevision
      : undefined;
  }

  private async ensureRepository(record: RunnerRecord): Promise<void> {
    // Seed archives and older local checkpoints may predate Git initialization.
    // Keep dependencies/build output out of subsequent agent change detection.
    const result = await this.post(record, '/_agent/exec', {
      command: "if [ ! -e .git ]; then git init -q && printf '%s\\n' 'node_modules/' 'dist/' '.next/' >> .git/info/exclude && git add . && git commit --allow-empty -qm 'Local project baseline'; fi",
    }, 60_000);
    if (!result.success) throw new Error('Local runner could not initialize its project Git repository');
  }

  private async health(record: RunnerRecord): Promise<AgentHealth> {
    const identity = connection(record);
    const response = await fetch(`${identity.baseUrl}/_agent/health`, { headers: identity.headers, signal: AbortSignal.timeout(2500) });
    if (!response.ok) throw new Error('Local runner health request failed');
    const health = await response.json() as AgentHealth;
    if (health.runnerId !== record.runnerId || health.leaseVersion !== String(record.leaseVersion) || health.projectId !== record.projectId) {
      throw new Error('Local runner identity check failed');
    }
    return health;
  }

  private async post(record: RunnerRecord, route: string, body: unknown, timeout = 10_000): Promise<any> {
    const identity = connection(record);
    const response = await fetch(`${identity.baseUrl}${route}`, {
      method: 'POST', headers: { ...identity.headers, 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Local runner ${route} failed (${response.status}): ${payload.error || 'request rejected'}`);
    return payload;
  }

  private async waitForAgent(record: RunnerRecord): Promise<void> {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      try {
        const health = await this.health(record);
        if (health.status === 'ok') return;
      } catch { /* Startup probes run until the bounded deadline. */ }
      await new Promise(resolve => setTimeout(resolve, 350));
    }
    throw new Error('The local runner agent did not become healthy within 90 seconds');
  }

  private async waitForPreview(record: RunnerRecord): Promise<void> {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try {
        const result = await this.post(record, '/_agent/gateway/traffic', { allowed: true });
        if (result.success && result.allowed) return;
      } catch { /* The gateway checks Vite before allowing browser traffic. */ }
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    throw new Error('The local Vite preview did not become ready within 60 seconds');
  }

  private async setTraffic(record: RunnerRecord, allowed: boolean): Promise<void> {
    const result = await this.post(record, '/_agent/gateway/traffic', { allowed });
    if (!result.success || result.allowed !== allowed) throw new Error('Local runner traffic gate rejected the transition');
  }

  private async stopProject(projectId: string, checkpoint: boolean): Promise<void> {
    await this.starting.get(projectId)?.catch(() => undefined);
    const record = this.records.get(projectId) || await this.readRecord(projectId);
    if (!record) return;
    this.records.set(projectId, record);
    let reachable = false;
    try {
      const health = await this.health(record);
      reachable = health.status === 'ok';
    } catch (error) {
      // A saved state file can outlive its Docker containers after a restart.
      // There is no live filesystem to checkpoint in that case.
      if (checkpoint && await this.hasContainers(record)) throw error;
    }
    if (checkpoint && !reachable && await this.hasContainers(record)) {
      throw new Error('The local runner is unhealthy while its containers still exist.');
    }
    if (reachable && checkpoint) {
      try {
        await this.setTraffic(record, false);
        const project = await ProjectMetadata.findOne({ aiProjectId: projectId });
        if (project && project.status !== 'deleted') {
          await this.bindProject(record);
          const { CheckpointService } = await import('../services/CheckpointService.js');
          await CheckpointService.createCheckpoint(project.userId, project._id.toString(), projectId, undefined, { closeCodeBatch: true });
        }
      } catch (error) {
        // Preserve a live filesystem if its final checkpoint could not be saved.
        try { await this.setTraffic(record, true); } catch { /* Container may already be gone. */ }
        throw error;
      }
    }
    await this.removeContainers(record);
    await ProjectMetadata.updateOne(
      { aiProjectId: projectId, activeRunnerId: record.runnerId, runnerLeaseVersion: record.leaseVersion },
      { $unset: { activeRunnerId: 1, runnerLeaseVersion: 1, directCodeBatch: 1 }, $set: { runnerStatus: 'none' } },
    );
    this.records.delete(projectId);
    await fs.rm(path.join(localDirectory(), projectId), { recursive: true, force: true });
  }

  private async bindProject(record: RunnerRecord, restored?: { checkpointId: string; sourceRevision?: string }): Promise<void> {
    const result = await ProjectMetadata.updateOne(
      { _id: record.projectId, aiProjectId: record.aiProjectId, status: { $ne: 'deleted' },
        ...(restored ? { lastCheckpointId: restored.checkpointId } : {}) },
      { $set: {
        activeRunnerId: record.runnerId,
        runnerLeaseVersion: record.leaseVersion,
        runnerStatus: 'ready',
        lastRunnerActivityAt: new Date(),
        ...(restored?.sourceRevision ? { draftCheckpointRevision: restored.sourceRevision } : {}),
      } },
    );
    if (result.matchedCount !== 1) throw new Error('Local runner could not bind its project checkpoint fence');
  }

  private async removeContainers(record: RunnerRecord): Promise<void> {
    for (const name of [record.agent, record.gateway]) {
      const exists = await docker(['ps', '-aq', '--filter', `name=^/${name}$`, '--filter', `label=bumpai.local.owner=${ownerLabel()}`]);
      if (exists) await docker(['rm', '-f', name]);
    }
  }

  private async hasContainers(record: RunnerRecord): Promise<boolean> {
    for (const name of [record.agent, record.gateway]) {
      if (await docker(['ps', '-aq', '--filter', `name=^/${name}$`, '--filter', `label=bumpai.local.owner=${ownerLabel()}`])) return true;
    }
    return false;
  }

  private async persist(record: RunnerRecord): Promise<void> {
    const directory = path.join(localDirectory(), record.aiProjectId);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const filename = path.join(directory, 'state.json');
    await fs.writeFile(`${filename}.tmp`, JSON.stringify(record), { mode: 0o600 });
    await fs.rename(`${filename}.tmp`, filename);
  }

  private async readRecord(projectId: string): Promise<RunnerRecord | undefined> {
    try {
      const record = JSON.parse(await fs.readFile(path.join(localDirectory(), projectId, 'state.json'), 'utf8')) as RunnerRecord;
      const prefix = `bump-local-${ownerLabel()}-${projectId}`;
      if (record.schemaVersion !== 1 || record.aiProjectId !== projectId || record.gateway !== `${prefix}-gateway` || record.agent !== `${prefix}-agent` || !Number.isInteger(record.port)) {
        throw new Error('Local runner state is invalid');
      }
      return record;
    } catch (error: any) {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    }
  }
}

export const localRunnerRuntime = new LocalRunnerRuntime();
