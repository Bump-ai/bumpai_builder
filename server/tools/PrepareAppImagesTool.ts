import path from 'node:path';
import { Mutex } from 'async-mutex';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { sendToSession } from '../services/SocketManager.js';
import { prepareAppImages } from '../services/BuildImagePreparation.js';
import { validateAppImageSlots, type AppImageSlot } from '../services/AppImagePlan.js';
import { generateVisualAssetPlan } from '../services/PlanningService.js';

interface Params {
  slots?: AppImageSlot[];
  reason?: string;
}

const projectQueues = new Map<string, Mutex>();

function queueFor(projectId: string): Mutex {
  let queue = projectQueues.get(projectId);
  if (!queue) {
    queue = new Mutex();
    projectQueues.set(projectId, queue);
  }
  return queue;
}

export class PrepareAppImagesTool {
  name = 'prepare_app_images';
  description = 'Plan and prepare zero to eight images when app content needs imagery. For an initial app or approved Plan, call with {} to use the creator request or approved slots; completed initial decisions are reused. For later image changes, provide slots and a reason. Available at any stage, but prefer after initial content makes the intended slots clear. Unrelated build, database, auth or UI-test repairs need no image call. Creates selected images sequentially and returns exact URLs for the intended source. Preserve supplied and existing originals.';
  public decisionRecorded = false;
  public generatedCount = 0;
  private decisionSignature?: string;
  private requestId?: string;
  private firstBuildPlanner?: { prompt: string; modelId: string; apiKey: string; conversationId: string; reasoningEffort?: unknown };
  private firstBuildDecision?: { slots: AppImageSlot[]; reason: string };
  private restoredPreparation?: NonNullable<import('../models/ProjectMetadata.mongoose.js').IProjectMetadata['initialBuildImages']>;
  private readonly projectId: string;

  constructor(workingDir: string, private readonly sessionId: string, private readonly approvedPlanBuild = false) {
    const folder = path.basename(workingDir);
    this.projectId = folder.startsWith('project-') ? folder.slice('project-'.length) : folder;
  }

  configureFirstBuildPlanner(planner: { prompt: string; modelId: string; apiKey: string; conversationId: string; reasoningEffort?: unknown }): void {
    this.firstBuildPlanner = planner;
  }

  configureRequestId(requestId: string): void { this.requestId = requestId; }

  async restoreFirstBuildDecision(): Promise<boolean> {
    // A newly approved Plan supplies its own slots; do not replace it with an older decision.
    if (this.approvedPlanBuild) return false;
    const project = await ProjectMetadata.findOne({ aiProjectId: this.projectId }).select('initialBuildImages').lean();
    const saved = project?.initialBuildImages;
    if (!saved?.completedAt || !saved.reason || !Array.isArray(saved.generated)) return false;
    this.restoredPreparation = saved;
    this.decisionRecorded = true;
    // No assets were newly generated in this request, so no gratuitous source edit is required.
    this.generatedCount = 0;
    return true;
  }

  toGeminiFunction() {
    return {
      name: this.name,
      description: this.description,
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'Why these images serve a later edit. Required when later-edit slots is empty.' },
          slots: {
            type: 'array',
            description: 'Zero to eight images for later edits. Omit for a first build or approved Plan build.',
            items: {
              type: 'object',
              properties: {
                assetKey: { type: 'string', description: 'Stable unique key for this image slot.' },
                title: { type: 'string', description: 'Short title shown in the chat gallery.' },
                prompt: { type: 'string', description: 'Precise prompt for this one new image.' },
                purpose: { type: 'string', description: 'Where this image belongs in the app, including its matching product when relevant.' },
                altText: { type: 'string', description: 'Accessible description.' },
                aspectRatio: { type: 'string', enum: ['1:1', '16:9', '9:16', '4:3', '3:4'] },
              },
              required: ['assetKey', 'title', 'prompt', 'purpose'],
            },
          },
        },
      },
    };
  }

  async execute(params: Params = {}, options?: { abortSignal?: AbortSignal; toolCallId?: string }) {
    return queueFor(this.projectId).runExclusive(async () => {
      if (options?.abortSignal?.aborted) throw new Error('AbortError');
      if (this.restoredPreparation && params.slots === undefined) {
        return { success: true, decisionRecorded: true, reused: true, reason: this.restoredPreparation.reason,
          generated: this.restoredPreparation.generated, failures: 0,
          instruction: 'Reuse the completed initial image decision and existing image references. Do not generate replacement images just to repair or verify this app.' };
      }
      const project = await ProjectMetadata.findOne({ aiProjectId: this.projectId })
        .select('planningImagePlan planningRevision').lean();
      if (!project) throw new Error('Project not found while preparing app images.');
      const approvedPlan = this.approvedPlanBuild && project.planningImagePlan?.revision === project.planningRevision
        ? project.planningImagePlan : undefined;
      if (this.approvedPlanBuild && !approvedPlan) throw new Error('The approved image plan is unavailable. Retry Plan approval.');
      const explicitSlots = params.slots !== undefined;
      if (!approvedPlan && !explicitSlots && this.firstBuildPlanner && !this.firstBuildDecision) {
        const planner = this.firstBuildPlanner;
        const decision = await generateVisualAssetPlan(
          planner.prompt, '', {}, planner.modelId, planner.apiKey, planner.conversationId, planner.reasoningEffort,
        );
        this.firstBuildDecision = { slots: decision.assets, reason: decision.reason };
      }
      const slots = validateAppImageSlots(approvedPlan?.slots ?? (explicitSlots ? params.slots : this.firstBuildDecision?.slots));
      const reason = approvedPlan?.reason || (explicitSlots ? params.reason?.trim() : this.firstBuildDecision?.reason || params.reason?.trim());
      if (slots.length === 0 && !reason) throw new Error('Explain why this app needs no generated images.');
      const signature = JSON.stringify({ slots, reason: reason || '' });
      if (this.decisionSignature && this.decisionSignature !== signature) {
        throw new Error('This Build request already has an image decision. Reuse its returned paths, or start a new request to change the image plan.');
      }
      const requestId = this.requestId || options?.toolCallId || `images-${Date.now()}`;
      this.decisionSignature = signature;
      const result = await prepareAppImages({
        aiProjectId: this.projectId,
        requestId,
        slots,
        imageApiKey: process.env.GEMINI_API_KEY || '',
        abortSignal: options?.abortSignal,
        onEvent: event => sendToSession(this.sessionId, { ...event, requestId }),
      });
      this.generatedCount = result.assets.length;
      if (options?.abortSignal?.aborted) throw new Error('AbortError');
      if (result.failures === 0 && ((this.firstBuildPlanner && !explicitSlots) || this.approvedPlanBuild)) {
        const saved = { completedAt: new Date(), reason: reason || 'Prepared the selected app images.', generated: result.assets.map(asset => ({
          assetKey: asset.assetKey, title: asset.title, purpose: asset.purpose, publicUrl: asset.publicUrl, publicPath: asset.publicPath, altText: asset.altText,
        })) };
        const written = await ProjectMetadata.updateOne({ aiProjectId: this.projectId }, { $set: { initialBuildImages: saved } });
        if (written.matchedCount !== 1) throw new Error('Could not save the initial app image decision.');
      }
      this.decisionRecorded = result.failures === 0;
      return {
        success: result.failures === 0,
        decisionRecorded: this.decisionRecorded,
        reason: reason || '',
        generated: result.assets.map(asset => ({
          assetKey: asset.assetKey,
          title: asset.title,
          purpose: asset.purpose,
          publicUrl: asset.publicUrl,
          publicPath: asset.publicPath,
          altText: asset.altText,
        })),
        failures: result.failures,
        instruction: result.assets.length
          ? 'Use each exact publicUrl for its intended app slot, then verify image references and build. Do not reference failed images.'
          : 'No new generated images were needed for this app request.',
      };
    });
  }
}
