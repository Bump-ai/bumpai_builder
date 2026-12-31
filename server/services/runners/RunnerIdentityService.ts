import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import RunnerInstance from '../../models/RunnerInstance.mongoose.js';
import { RunnerCredentialService } from './RunnerCredentialService.js';
import { runnerPrivateBaseUrl } from './RunnerInternalUrl.js';

export interface RunnerControlIdentity {
  baseUrl: string;
  headers: {
    'x-agent-secret': string;
    'x-runner-id': string;
    'x-runner-lease-version': string;
  };
  runnerId: string;
  leaseVersion: number;
  publicUrl?: string;
  state: 'ACTIVE' | 'IDLE' | 'DRAINING';
}

export class RunnerIdentityService {
  constructor(private readonly credentials = new RunnerCredentialService()) {}

  async getForProject(aiProjectId: string): Promise<RunnerControlIdentity> {
    const project = await ProjectMetadata.findOne({ aiProjectId })
      .select('activeRunnerId runnerLeaseVersion runnerStatus');
    if (!project?.activeRunnerId || !project.runnerLeaseVersion) {
      throw new Error('Project has no active Runner V2 lease');
    }

    const runner = await RunnerInstance.findOne({
      environment: (process.env.BUMPAI_ENVIRONMENT || '').toLowerCase(),
      runnerId: project.activeRunnerId,
      projectId: project._id,
      leaseVersion: project.runnerLeaseVersion,
      state: { $in: ['ACTIVE', 'IDLE', 'DRAINING'] }
    }).select('+credentialCiphertext +credentialIv +credentialTag +credentialKeyVersion');
    if (!runner) throw new Error('Runner V2 identity fence rejected the project lease');

    const secret = this.credentials.decrypt({
      credentialCiphertext: runner.credentialCiphertext,
      credentialIv: runner.credentialIv,
      credentialTag: runner.credentialTag,
      credentialKeyVersion: runner.credentialKeyVersion
    }, {
      environment: runner.environment,
      runnerId: runner.runnerId,
      leaseVersion: runner.leaseVersion
    });

    const liveDomain = process.env.DEV_SERVER_DOMAIN?.trim();
    if (process.env.NODE_ENV === 'production' && !liveDomain) throw new Error('DEV_SERVER_DOMAIN is required for Runner V2');
    return {
      baseUrl: runnerPrivateBaseUrl(runner.namespace, runner.revisionName),
      headers: {
        'x-agent-secret': secret,
        'x-runner-id': runner.runnerId,
        'x-runner-lease-version': String(runner.leaseVersion)
      },
      runnerId: runner.runnerId,
      leaseVersion: runner.leaseVersion,
      publicUrl: liveDomain ? `https://${runner.serviceName}.${liveDomain}` : undefined,
      state: runner.state as RunnerControlIdentity['state']
    };
  }
}

export const runnerIdentityService = new RunnerIdentityService();
