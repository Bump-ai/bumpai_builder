import { WebSocket } from 'ws';
import { readProjectConnectorIds, type ProjectConnectorId } from '../../../src/lib/builder/connectors.js';
import ProjectMetadata, { type IPlanningQuestion } from '../../models/ProjectMetadata.mongoose.js';
import { Profile } from '../../models/Profile.mongoose.js';
import WorkspaceSubscription from '../../models/WorkspaceSubscription.mongoose.js';
import { checkProjectAccess } from '../../utils/workspaceUtils.js';
import { platformModelKeyName, findModelConfig, normalizeModelId } from '../../config/llm_models.js';
import { checkModelAccess } from '../../../src/lib/builder/model-access.js';
import { generatePlan, generatePlanningQuestionsWithTool, generateVisualAssetPlan, respondToPlanConversation, revisePlan } from '../../services/PlanningService.js';
import { briefFromIntroAnswer, introPlanningQuestion, isIntroPlanningQuestion } from '../../services/PlanConversation.js';
import { getPlanAssetState, markProjectAssetsSuperseded } from '../../services/GeneratedAssetService.js';
import { ChatHistoryManager } from '../../chat-history.js';
import { PLAN_INTRO_QUESTION_ID, PLAN_INTRO_SKIP, planIntroSkippedReply, planningAcknowledgement, visiblePlanReply } from '../../../src/lib/builder/planning-copy.js';
import { resolveGenerationCredential } from '../../services/credentials/CredentialBrokerClient.js';
import type { AppImagePlan } from '../../services/AppImagePlan.js';

const imageDecisionHeading = '\n\n## Bump image decision\n';

function withImageDecision(plan: string, decision: AppImagePlan): string {
  const lines = decision.slots.length
    ? decision.slots.map(slot => `- **${slot.title}**: ${slot.purpose}`).join('\n')
    : `- No generated images: ${decision.reason}`;
  return `${plan.trim()}${imageDecisionHeading}${lines}\n\nImages are created during Build, after initial app content is written.`;
}

type PlanPayload = {
  projectId: string;
  sessionId: string;
  requestId?: string;
  prompt?: string;
  connectorIds?: ProjectConnectorId[];
  files?: Array<Record<string, unknown>>;
  answers?: Record<string, string>;
  instruction?: string;
  model?: string;
  apiKey?: string;
  apiKeyId?: string;
  reasoningEffort?: unknown;
};

async function stateOf(project: any) {
  const assetState = await getPlanAssetState(String(project._id), project.planningRevision || undefined).catch(() => ({ assets: [], batch: undefined }));
  return {
    status: project.planningStatus || 'idle',
    prompt: project.planningPrompt || '',
    connectorIds: readProjectConnectorIds(project.planningConnectorIds),
    questions: project.planningQuestions || [],
    answers: project.planningAnswers || {},
    plan: project.planningPlan || null,
    revision: project.planningRevision || 0,
    model: normalizeModelId(project.planningModel),
    generatedAssets: assetState.assets,
    assetBatch: assetState.batch,
  };
}

async function sendState(ws: WebSocket, project: any, type = 'plan_state') {
  ws.send(JSON.stringify({ type, planState: await stateOf(project) }));
}

async function persistPlanningConversation(sessionId: string, requestId: string, prompt: string, reply = planningAcknowledgement(prompt), connectorIds?: ProjectConnectorId[]) {
  const history = new ChatHistoryManager(sessionId);
  await history.loadFromDatabase();
  const requestStepId = `plan-request-${requestId}`;
  if (history.getHistory().some((message) => message.stepId === requestStepId)) return;

  history.addMessage('human', prompt, { stepId: requestStepId, connectorIds });
  history.addMessage('assistant', reply, { stepId: `plan-ack-${requestId}` });
  await history.saveToDatabase();
}

async function persistPlanningAnswer(sessionId: string, stepId: string, answer: string, reply: string) {
  const history = new ChatHistoryManager(sessionId);
  await history.loadFromDatabase();
  if (history.getHistory().some(message => message.stepId === stepId)) return;
  history.addMessage('human', answer, { stepId: `${stepId}-answer` });
  history.addMessage('assistant', reply, { stepId });
  await history.saveToDatabase();
}

function sendPlanningReply(ws: WebSocket, requestId: string, reply: string) {
  ws.send(JSON.stringify({ type: 'new_message', requestId, message: {
    role: 'model', parts: [{ text: reply }], requestId, timestamp: new Date().toISOString(),
  } }));
}

function sendPlanningAnswer(ws: WebSocket, requestId: string, answer: string) {
  ws.send(JSON.stringify({ type: 'new_message', requestId, message: {
    role: 'user', parts: [{ text: answer }], requestId, timestamp: new Date().toISOString(),
  } }));
}

async function authorizePlan(project: any, userId: string, modelId: string, hasCredential: boolean, shareTokenRole?: string | null) {
  if (shareTokenRole === 'viewer') return { ok: false, code: 'ROLE_VIOLATION', message: 'Viewers cannot create or change plans.' };
  if (!shareTokenRole) {
    const access = await checkProjectAccess(project, userId);
    if (!access.hasAccess || access.role === 'viewer') return { ok: false, code: 'ROLE_VIOLATION', message: 'You do not have permission to change this project.' };
  }
  const config = findModelConfig(modelId);
  if (!config) return { ok: false, code: 'UNSUPPORTED_MODEL', message: 'The selected AI model is not supported.' };
  const subscription = project.workspaceId ? await WorkspaceSubscription.findOne({ workspaceId: project.workspaceId }) : null;
  const access = checkModelAccess({
    modelId: normalizeModelId(modelId),
    planId: subscription?.planId as 'free' | 'solo' | 'team' | null | undefined,
    subscriptionStatus: subscription?.status,
    hasApiKey: !config.requiresUserKey || hasCredential,
    enforcePaidPlan: Boolean(project.workspaceId),
    requirement: { provider: config.provider, requiresUserKey: config.requiresUserKey, requiresPaidPlan: config.requiresUserKey },
  });
  if (!access.ok) return { ok: false, code: access.code, message: access.message };
  return { ok: true as const, config };
}

async function resolvePlanCredential(project: any, userId: string, modelId: string, payload: PlanPayload): Promise<string> {
  const config = findModelConfig(modelId);
  if (!config) throw Object.assign(new Error('The selected AI model is not supported.'), { code: 'UNSUPPORTED_MODEL' });
  if (!config.requiresUserKey) return process.env[platformModelKeyName(config)] || '';
  return (await resolveGenerationCredential({
    userId,
    credentialId: payload.apiKeyId,
    legacyApiKey: payload.apiKey,
    model: config,
    projectId: String(project._id),
    requestId: typeof payload.requestId === 'string' && payload.requestId ? payload.requestId : `plan-${Date.now()}`,
  })) || '';
}

export async function handlePlanStart(ws: WebSocket, data: { payload: PlanPayload }, userId: string, shareTokenRole?: string | null) {
  const payload = data.payload || {};
  const project = await ProjectMetadata.findById(payload.projectId);
  if (!project) return ws.send(JSON.stringify({ type: 'error', code: 'PROJECT_NOT_FOUND', message: 'Project not found.' }));
  const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
  const connectorIds = readProjectConnectorIds(payload.connectorIds);
  const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
  const model = normalizeModelId(payload.model);
  if (!prompt) return ws.send(JSON.stringify({ type: 'error', code: 'INVALID_PLAN_PROMPT', message: 'Describe what you want to plan first.', requestId: payload.requestId }));
  if (!sessionId) return ws.send(JSON.stringify({ type: 'error', code: 'INVALID_PLAN_SESSION', message: 'The Builder session is unavailable. Refresh and try again.', requestId: payload.requestId }));

  const requestId = typeof payload.requestId === 'string' && payload.requestId ? payload.requestId : `plan-${Date.now()}`;
  const auth = await authorizePlan(project, userId, model, Boolean(payload.apiKeyId || payload.apiKey), shareTokenRole);
  if (!auth.ok) return ws.send(JSON.stringify({ type: 'error', code: auth.code, message: auth.message, requestId }));
  let credential: string;
  try { credential = await resolvePlanCredential(project, userId, model, { ...payload, requestId }); }
  catch (error: any) { return ws.send(JSON.stringify({ type: 'error', code: error?.code || 'CREDENTIAL_BROKER_ERROR', message: error?.message || 'The selected API key is unavailable.', requestId })); }
  const history = new ChatHistoryManager(sessionId);
  await history.loadFromDatabase();
  const recent = history.getHistory()
    .filter(message => (message.role === 'human' || message.role === 'assistant') && !message.isToolCall && message.content?.trim())
    .slice(-8).map(message => ({ role: message.role as 'human' | 'assistant', content: (message.stepId?.startsWith('plan-ack-') ? visiblePlanReply(message.content) : message.content).slice(0, 1500) }));
  const firstName = (await Profile.findOne({ auth0Id: userId }).select('name').lean().catch(() => null))?.name?.trim().split(/\s+/)[0];
  const decision = await respondToPlanConversation(prompt, recent, firstName, model, credential, String(project._id), payload.reasoningEffort);
  await persistPlanningConversation(sessionId, requestId, prompt, decision.reply, connectorIds);
  sendPlanningReply(ws, requestId, decision.reply);
  if (decision.kind === 'conversation') {
    await ProjectMetadata.findByIdAndUpdate(project._id, {
      $set: { planningStatus: 'idle', planningQuestions: [], planningAnswers: {}, planningRevision: 0, planningModel: model },
      $unset: { planningPrompt: 1, planningConnectorIds: 1, planningPlan: 1, planningBasePlan: 1, planningImagePlan: 1 },
    });
    await markProjectAssetsSuperseded(String(project._id));
    ws.send(JSON.stringify({ type: 'plan_conversation_reply', requestId }));
    return;
  }
  await ProjectMetadata.findByIdAndUpdate(project._id, {
    planningStatus: 'generating', planningPrompt: prompt, planningConnectorIds: connectorIds ?? [], planningQuestions: [], planningAnswers: {}, planningPlan: null, planningBasePlan: null, planningImagePlan: null, planningRevision: 0, planningModel: model,
  });
  await markProjectAssetsSuperseded(String(project._id));
  if (decision.kind === 'intro') {
    const updated = await ProjectMetadata.findByIdAndUpdate(project._id, {
      planningStatus: 'questions', planningQuestions: [introPlanningQuestion()],
    }, { new: true });
    if (updated) await sendState(ws, updated, 'plan_questions');
    return;
  }
  const updated = await ProjectMetadata.findByIdAndUpdate(project._id, { planningStatus: 'questions', planningQuestions: decision.questions, planningAnswers: {} }, { new: true });
  if (updated) await sendState(ws, updated, 'plan_questions');
}

export async function handlePlanAnswers(ws: WebSocket, data: { payload: PlanPayload }, userId: string, shareTokenRole?: string | null) {
  const payload = data.payload || {};
  const project = await ProjectMetadata.findById(payload.projectId);
  if (!project) return ws.send(JSON.stringify({ type: 'error', code: 'PROJECT_NOT_FOUND', message: 'Project not found.' }));
  const model = normalizeModelId(payload.model || project.planningModel);
  const submittedAnswers = payload.answers && typeof payload.answers === 'object' ? payload.answers : {};
  const intro = isIntroPlanningQuestion((project.planningQuestions || []) as IPlanningQuestion[]);
  const introAnswer = intro ? String(submittedAnswers[PLAN_INTRO_QUESTION_ID] || '').trim() : '';
  if (intro && introAnswer === PLAN_INTRO_SKIP) {
    if (shareTokenRole === 'viewer') return ws.send(JSON.stringify({ type: 'error', code: 'ROLE_VIOLATION', message: 'Viewers cannot change plans.' }));
    if (!shareTokenRole) {
      const access = await checkProjectAccess(project, userId);
      if (!access.hasAccess || access.role === 'viewer') return ws.send(JSON.stringify({ type: 'error', code: 'ROLE_VIOLATION', message: 'You do not have permission to change this project.' }));
    }
    await ProjectMetadata.findByIdAndUpdate(project._id, {
      $set: { planningStatus: 'idle', planningQuestions: [], planningAnswers: { [PLAN_INTRO_QUESTION_ID]: PLAN_INTRO_SKIP }, planningRevision: 0 },
      $unset: { planningPrompt: 1, planningConnectorIds: 1, planningPlan: 1, planningBasePlan: 1, planningImagePlan: 1 },
    });
    const requestId = payload.requestId || `plan-intro-skip-${Date.now()}`;
    await persistPlanningAnswer(payload.sessionId, `plan-intro-skip-${requestId}`, 'Skipped the first planning question', planIntroSkippedReply);
    sendPlanningAnswer(ws, requestId, 'Skipped the first planning question');
    sendPlanningReply(ws, requestId, planIntroSkippedReply);
    ws.send(JSON.stringify({ type: 'plan_intro_skipped', requestId }));
    return;
  }
  const auth = await authorizePlan(project, userId, model, Boolean(payload.apiKeyId || payload.apiKey), shareTokenRole);
  if (!auth.ok) return ws.send(JSON.stringify({ type: 'error', code: auth.code, message: auth.message }));
  let credential: string;
  try { credential = await resolvePlanCredential(project, userId, model, payload); }
  catch (error: any) { return ws.send(JSON.stringify({ type: 'error', code: error?.code || 'CREDENTIAL_BROKER_ERROR', message: error?.message || 'The selected API key is unavailable.' })); }
  if (intro) {
    const answer = introAnswer;
    if (!answer) return ws.send(JSON.stringify({ type: 'error', code: 'PLAN_ANSWER_REQUIRED', message: 'Choose an option or write what you want to build.' }));
    const brief = briefFromIntroAnswer(answer);
    const answers = { [PLAN_INTRO_QUESTION_ID]: answer };
    await ProjectMetadata.findByIdAndUpdate(project._id, { planningStatus: 'generating', planningPrompt: brief, planningAnswers: answers, planningModel: model });
    const requestId = payload.requestId || `plan-intro-${Date.now()}`;
    await persistPlanningConversation(payload.sessionId, requestId, brief);
    sendPlanningAnswer(ws, requestId, brief);
    sendPlanningReply(ws, requestId, planningAcknowledgement(brief));
    ws.send(JSON.stringify({ type: 'plan_status', status: 'generating', requestId }));
    const questions = await generatePlanningQuestionsWithTool(brief, model, credential, String(project._id), payload.reasoningEffort);
    const updated = await ProjectMetadata.findByIdAndUpdate(project._id, { planningStatus: 'questions', planningQuestions: questions, planningAnswers: answers }, { new: true });
    if (updated) await sendState(ws, updated, 'plan_questions');
    return;
  }
  const answers = { ...(project.planningAnswers || {}), ...submittedAnswers };
  await ProjectMetadata.findByIdAndUpdate(project._id, { planningStatus: 'generating', planningAnswers: answers, planningModel: model });
  ws.send(JSON.stringify({ type: 'plan_status', status: 'generating' }));
  const plan = await generatePlan(project.planningPrompt || '', (project.planningQuestions || []) as IPlanningQuestion[], answers, model, credential, String(project._id), payload.reasoningEffort);
  const planRevision = (project.planningRevision || 0) + 1;
  let imagePlan: AppImagePlan;
  try {
    const decision = await generateVisualAssetPlan(project.planningPrompt || '', plan, answers, model, credential, String(project._id), payload.reasoningEffort);
    imagePlan = { revision: planRevision, reason: decision.reason, slots: decision.assets };
  } catch (error) {
    await ProjectMetadata.updateOne({ _id: project._id }, { $set: { planningStatus: 'questions' } });
    return ws.send(JSON.stringify({ type: 'error', code: 'IMAGE_PLAN_FAILED', message: error instanceof Error ? error.message : 'The image decision could not be prepared. Please retry.' }));
  }
  await markProjectAssetsSuperseded(String(project._id));
  const updated = await ProjectMetadata.findByIdAndUpdate(project._id, { planningStatus: 'plan', planningBasePlan: plan, planningPlan: withImageDecision(plan, imagePlan), planningImagePlan: imagePlan, planningRevision: planRevision }, { new: true });
  if (updated) await sendState(ws, updated, 'plan_ready');
}

export async function handlePlanRevision(ws: WebSocket, data: { payload: PlanPayload }, userId: string, shareTokenRole?: string | null) {
  const payload = data.payload || {};
  const project = await ProjectMetadata.findById(payload.projectId);
  if (!project) return ws.send(JSON.stringify({ type: 'error', code: 'PROJECT_NOT_FOUND', message: 'Project not found.' }));
  const instruction = typeof payload.instruction === 'string' ? payload.instruction.trim() : '';
  if (!instruction) return ws.send(JSON.stringify({ type: 'error', code: 'INVALID_PLAN_REVISION', message: 'Describe the change you want in the plan.' }));
  const model = normalizeModelId(payload.model || project.planningModel);
  const auth = await authorizePlan(project, userId, model, Boolean(payload.apiKeyId || payload.apiKey), shareTokenRole);
  if (!auth.ok) return ws.send(JSON.stringify({ type: 'error', code: auth.code, message: auth.message }));
  let credential: string;
  try { credential = await resolvePlanCredential(project, userId, model, payload); }
  catch (error: any) { return ws.send(JSON.stringify({ type: 'error', code: error?.code || 'CREDENTIAL_BROKER_ERROR', message: error?.message || 'The selected API key is unavailable.' })); }
  await ProjectMetadata.findByIdAndUpdate(project._id, { planningStatus: 'generating', planningModel: model });
  ws.send(JSON.stringify({ type: 'plan_status', status: 'generating' }));
  const plan = await revisePlan(project.planningBasePlan || project.planningPlan || '', instruction, model, credential, String(project._id), payload.reasoningEffort);
  const planRevision = (project.planningRevision || 0) + 1;
  let imagePlan: AppImagePlan;
  try {
    const decision = await generateVisualAssetPlan(project.planningPrompt || '', plan, project.planningAnswers || {}, model, credential, String(project._id), payload.reasoningEffort);
    imagePlan = { revision: planRevision, reason: decision.reason, slots: decision.assets };
  } catch (error) {
    await ProjectMetadata.updateOne({ _id: project._id }, { $set: { planningStatus: 'plan' } });
    return ws.send(JSON.stringify({ type: 'error', code: 'IMAGE_PLAN_FAILED', message: error instanceof Error ? error.message : 'The image decision could not be revised. Please retry.' }));
  }
  await markProjectAssetsSuperseded(String(project._id));
  const updated = await ProjectMetadata.findByIdAndUpdate(project._id, { planningStatus: 'plan', planningBasePlan: plan, planningPlan: withImageDecision(plan, imagePlan), planningImagePlan: imagePlan, planningRevision: planRevision }, { new: true });
  if (updated) await sendState(ws, updated, 'plan_revision_completed');
}

export async function handlePlanApprove(ws: WebSocket, data: { payload: PlanPayload }, userId: string, shareTokenRole?: string | null) {
  const payload = data.payload || {};
  const project = await ProjectMetadata.findById(payload.projectId);
  if (!project) return ws.send(JSON.stringify({ type: 'error', code: 'PROJECT_NOT_FOUND', message: 'Project not found.' }));
  if (!project.planningPlan) return ws.send(JSON.stringify({ type: 'error', code: 'PLAN_NOT_READY', message: 'Finish the plan before building.' }));
  const model = normalizeModelId(payload.model || project.planningModel);
  const auth = await authorizePlan(project, userId, model, Boolean(payload.apiKeyId || payload.apiKey), shareTokenRole);
  if (!auth.ok) return ws.send(JSON.stringify({ type: 'error', code: auth.code, message: auth.message }));
  let credential: string;
  try { credential = await resolvePlanCredential(project, userId, model, payload); }
  catch (error: any) { return ws.send(JSON.stringify({ type: 'error', code: error?.code || 'CREDENTIAL_BROKER_ERROR', message: error?.message || 'The selected API key is unavailable.' })); }
  let imagePlan = project.planningImagePlan;
  if (!imagePlan || imagePlan.revision !== (project.planningRevision || 0)) {
    try {
      const decision = await generateVisualAssetPlan(
        project.planningPrompt || '', project.planningBasePlan || project.planningPlan || '', project.planningAnswers || {},
        model, credential, String(project._id), payload.reasoningEffort,
      );
      imagePlan = { revision: project.planningRevision || 0, reason: decision.reason, slots: decision.assets };
    } catch (error) {
      return ws.send(JSON.stringify({ type: 'error', code: 'IMAGE_PLAN_FAILED', message: error instanceof Error ? error.message : 'The image plan could not be prepared. Please retry approval.' }));
    }
    const updatedPlan = await ProjectMetadata.findByIdAndUpdate(project._id, {
      planningStatus: 'plan',
      planningBasePlan: project.planningBasePlan || project.planningPlan,
      planningPlan: withImageDecision(project.planningBasePlan || project.planningPlan, imagePlan),
      planningImagePlan: imagePlan,
    }, { new: true });
    if (updatedPlan) await sendState(ws, updatedPlan, 'plan_ready');
    return;
  }
  const updated = await ProjectMetadata.findByIdAndUpdate(project._id, { planningStatus: 'approved', planningModel: model, planningImagePlan: imagePlan }, { new: true });
  if (!updated) return ws.send(JSON.stringify({ type: 'error', code: 'PLAN_APPROVAL_FAILED', message: 'The plan could not be approved.' }));
  const buildPrompt = `${updated.planningPrompt}\n\nApproved implementation plan:\n${updated.planningPlan}\n\nClarifying answers:\n${Object.entries(updated.planningAnswers || {}).map(([key, value]) => `- ${key}: ${value}`).join('\n')}\n\nApproved image decision: ${imagePlan.slots.length} generated image slots. After initial app code, call prepare_app_images with {} to resolve them in Build.`;
  const approvedPlanState = await stateOf(updated);
  ws.send(JSON.stringify({
    type: 'plan_approved',
    requestId: `plan-build-${Date.now()}`,
    buildPrompt,
    planState: { ...approvedPlanState, status: 'approved' },
  }));
}

export async function handlePlanSkip(ws: WebSocket, data: { payload: PlanPayload }, userId: string, shareTokenRole?: string | null) {
  const payload = data.payload || {};
  const project = await ProjectMetadata.findById(payload.projectId);
  if (!project) return ws.send(JSON.stringify({ type: 'error', code: 'PROJECT_NOT_FOUND', message: 'Project not found.' }));
  if (shareTokenRole === 'viewer') return ws.send(JSON.stringify({ type: 'error', code: 'ROLE_VIOLATION', message: 'Viewers cannot skip plans.' }));
  if (!shareTokenRole) {
    const access = await checkProjectAccess(project, userId);
    if (!access.hasAccess || access.role === 'viewer') {
      return ws.send(JSON.stringify({ type: 'error', code: 'ROLE_VIOLATION', message: 'You do not have permission to change this project.' }));
    }
  }

  await markProjectAssetsSuperseded(String(project._id));
  await ProjectMetadata.findByIdAndUpdate(project._id, {
    $set: {
      planningStatus: 'idle',
      planningQuestions: [],
      planningAnswers: {},
      planningRevision: 0,
    },
    $unset: {
      planningPrompt: 1,
      planningConnectorIds: 1,
      planningPlan: 1,
      planningBasePlan: 1,
      planningModel: 1,
      planningImagePlan: 1,
    },
  });
  ws.send(JSON.stringify({ type: 'plan_skipped', requestId: payload.requestId }));
}
