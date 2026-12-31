import mongoose, { type ClientSession } from 'mongoose';
import { hasPaidWorkspacePlan } from '../billing/entitlements.js';
import Project from '../models/ProjectMetadata.mongoose.js';
import Workspace from '../models/Workspace.mongoose.js';

const FREE_SITE_LIMIT = 5;

export class PublicationLimitError extends Error {
  readonly code = 'PUBLISHED_SITE_LIMIT';

  constructor() {
    super('Your Free workspace has reached its five-site limit. Unpublish an existing site or upgrade to Solo or Team to publish another.');
  }
}

type Publication = {
  _id: unknown;
  workspaceId?: unknown;
  publishedUrl?: string;
  lastPublishedAt?: Date;
};

async function checkCapacity(project: Publication, workspaceId: string, session?: ClientSession) {
  if (String(project.workspaceId) === workspaceId && project.publishedUrl && project.lastPublishedAt) return;
  const count = await Project.countDocuments({
    workspaceId, status: { $ne: 'deleted' }, publishedUrl: { $type: 'string', $ne: '' }, lastPublishedAt: { $ne: null },
  }).limit(FREE_SITE_LIMIT).session(session ?? null);
  if (count >= FREE_SITE_LIMIT && !await hasPaidWorkspacePlan(workspaceId, session)) throw new PublicationLimitError();
}

export async function preflightPublication(project: Publication) {
  if (!project.workspaceId) throw new Error('Assign this project to a workspace before publishing.');
  await checkCapacity(project, String(project.workspaceId));
}

// Only database work belongs here. The shared workspace write makes concurrent
// publications and transfers retry against the latest live-site count.
export async function updatePublication(
  projectId: unknown,
  change: { workspaceId: mongoose.Types.ObjectId } | {
    lastPublishedAt: Date; publishedUrl: string; publishedSubdomain: string; publishedEnvironment: string;
  },
) {
  await mongoose.connection.transaction(async session => {
    const project = await Project.findOne({ _id: projectId, status: { $ne: 'deleted' } })
      .select('workspaceId publishedUrl lastPublishedAt').session(session).lean();
    if (!project) throw new Error('Project unavailable.');
    const destination = 'workspaceId' in change ? change.workspaceId : project.workspaceId;
    if (!destination) throw new Error('Assign this project to a workspace before publishing.');
    if (!('workspaceId' in change) || (project.publishedUrl && project.lastPublishedAt)) {
      const lock = await Workspace.updateOne({ _id: destination }, { $inc: { publicationRevision: 1 } }, { session, timestamps: false });
      if (!lock.matchedCount) throw new Error('Workspace unavailable.');
      await checkCapacity(project, String(destination), session);
    }
    await Project.updateOne({ _id: projectId }, { $set: change }, { session });
  });
}
