import { WebSocket } from 'ws';
import { readProjectConnectorIds } from '../../../src/lib/builder/connectors.js';
import * as path from 'path';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import Workspace from '../../models/Workspace.mongoose.js';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import { checkProjectAccess } from '../../utils/workspaceUtils.js';
import { activeRequests, generateAdvancedResponse } from '../../ai-engine/index.js';
import { ViteServerManager } from '../../services/vite/ViteServerManager.js';
import { clearGlobalAiActiveState, setGlobalAiActiveState, sendToSession } from '../../services/SocketManager.js';
import { GENERATED_PROJECTS_ROOT } from '../../utils/pathUtils.js';
import { findModelConfig, normalizeModelId } from '../../config/llm_models.js';
import { checkModelAccess } from '../../../src/lib/builder/model-access.js';
import WorkspaceSubscription from '../../models/WorkspaceSubscription.mongoose.js';
import { ensureCreditLedger, expireCredits, releaseCreditReservation, reserveCredits } from '../../billing/creditService.js';
import { resolveGenerationCredential } from '../../services/credentials/CredentialBrokerClient.js';
import { hasBuiltProjectPreview } from '../../services/checkpoints/starter.js';
import { isLocalMode } from '../../local/config.js';
import { assertLocalModelExecution } from '../../local/provider.js';
import { isGenerationAdmissionClosed, trackGeneration } from '../../services/generationLifecycle.js';
import { parseDataSetupRequest } from '../../services/supabase/DataSetupRequest.js';
import { recordRunnerPrompt } from '../../services/runners/RunnerPresenceService.js';
import { bindSecurityRepair } from '../../services/app-security/repairs.js';
import { findReplayCheckpoint } from '../../services/messageReplay.js';
import { RemoteExecutionService } from '../../services/RemoteExecutionService.js';
import { recordGenerationStart } from '../../models/OperationalUsage.mongoose.js';

export async function handleGenerate(
  ws: WebSocket,
  data: any,
  userId: string,
  viteServerManager: ViteServerManager,
  shareTokenRole?: string | null
) {
  let { prompt } = data.payload;
  const { sessionId, projectId, files, model, requestId, apiKey: submittedApiKey, apiKeyId, approvedPlanBuild, securityRepairId } = data.payload;
  const replay = data.payload.replay;
  const connectorIds = readProjectConnectorIds(data.payload.connectorIds);
  if (replay !== undefined && (typeof replay?.requestId !== 'string' || !/^[\w-]{1,128}$/.test(replay.requestId) ||
    typeof replay.operationId !== 'string' || !/^[a-f0-9-]{36}$/.test(replay.operationId) || approvedPlanBuild || securityRepairId || data.payload.dataSetup)) {
    ws.send(JSON.stringify({ type: 'error', code: 'MESSAGE_REPLAY_INVALID', message: 'The edited message could not be replayed.', requestId }));
    return;
  }
  let dataSetup: ReturnType<typeof parseDataSetupRequest>;
  try {
    dataSetup = parseDataSetupRequest(data.payload.dataSetup);
  } catch {
    ws.send(JSON.stringify({ type: 'error', code: 'SUPABASE_INVALID_DATA', message: 'Choose the example-data option in Data setup and try again.', requestId }));
    return;
  }
  const normalizedModelId = normalizeModelId(model);
  const modelConfig = findModelConfig(normalizedModelId);
  if (!modelConfig) {
    ws.send(JSON.stringify({ type: 'error', code: 'UNSUPPORTED_MODEL', message: 'The selected AI model is not supported.', requestId }));
    return;
  }
  try {
    assertLocalModelExecution(modelConfig);
  } catch (error) {
    ws.send(JSON.stringify({ type: 'error', code: 'LOCAL_FIXTURE_MODEL', message: (error as Error).message, requestId }));
    return;
  }
  const providerMode: 'platform' | 'byok' = modelConfig.requiresUserKey ? 'byok' : 'platform';
  let apiKey: string | undefined;
  const billingRequestId = typeof requestId === 'string' && requestId ? requestId : `${sessionId}:${Date.now()}`;
  let byokAvailableCredits: number | undefined;
  console.log(`[WebSocket] 🤖 Received Generation Request for Session: ${sessionId} | Model: ${normalizedModelId} | BYOK: ${providerMode === 'byok'}`);

  if (!prompt || typeof prompt !== 'string' || !sessionId || typeof sessionId !== 'string' || !projectId || typeof projectId !== 'string') {
    ws.send(JSON.stringify({ type: 'error', message: 'Missing or invalid required parameters' }));
    return;
  }

  if (shareTokenRole === 'viewer') {
    console.warn(`[WebSocket] ⛔ Share token viewer tried to generate on project ${projectId}.`);
    ws.send(JSON.stringify({ type: 'error', code: 'ROLE_VIOLATION', message: 'Viewers are not allowed to modify projects or run AI generations.', requestId }));
    return;
  }

  // ✅ FIX: Fetch project FIRST to get correct aiProjectId and check Pod Status
  // Doing this BEFORE acquiring locks prevents a 'Booting' pod check from grabbing and dropping a lock
  // which was causing valid requests to be incorrectly rejected as 'CONCURRENT_REQUEST'.
  const project = await ProjectMetadata.findById(projectId);
  if (!project) {
    ws.send(JSON.stringify({ type: 'error', code: 'PROJECT_NOT_FOUND', message: 'Project not found' }));
    return;
  }

  if (!shareTokenRole || dataSetup || securityRepairId) {
    const { hasAccess, role } = await checkProjectAccess(project, userId);

    if (!hasAccess) {
      console.error(`[WebSocket] ⛔ Ownership violation on Generate.`);
      ws.send(JSON.stringify({ type: 'error', code: 'OWNERSHIP_VIOLATION', message: 'Unauthorized project access' }));
      return;
    }

    if (role === 'viewer') {
      console.warn(`[WebSocket] ⛔ Role violation. Viewer tried to generate on project ${projectId}.`);
      ws.send(JSON.stringify({ type: 'error', code: 'ROLE_VIOLATION', message: 'Viewers are not allowed to modify projects or run AI generations.', requestId }));
      return;
    }
    if (dataSetup && !['owner', 'admin'].includes(role)) {
      ws.send(JSON.stringify({ type: 'error', code: 'SUPABASE_FORBIDDEN', message: 'Only project owners and workspace admins can set up app data.', requestId }));
      return;
    }
    if (securityRepairId) {
      try {
        if (!['owner', 'admin'].includes(role)) throw new Error('Only owners and workspace admins can request security repairs.');
        const repair = await bindSecurityRepair(projectId, userId, securityRepairId, sessionId, requestId);
        prompt = repair.message;
      } catch (error) {
        ws.send(JSON.stringify({ type: 'error', code: 'APP_SECURITY_REPAIR_INVALID', message: (error as Error).message, requestId }));
        return;
      }
    }
  }

  let subscription: Awaited<ReturnType<typeof WorkspaceSubscription.findOne>> = null;
  if (providerMode === 'byok' && project.workspaceId) {
    subscription = await WorkspaceSubscription.findOne({ workspaceId: project.workspaceId });
  }
  const access = checkModelAccess({
    modelId: normalizedModelId,
    planId: subscription?.planId as 'free' | 'solo' | 'team' | null | undefined,
    subscriptionStatus: subscription?.status,
    hasApiKey: providerMode === 'platform' || (typeof apiKeyId === 'string' && apiKeyId.length > 0) || (typeof submittedApiKey === 'string' && submittedApiKey.trim().length > 0),
    enforcePaidPlan: Boolean(project.workspaceId),
    requirement: {
      provider: modelConfig.provider,
      requiresUserKey: modelConfig.requiresUserKey,
      requiresPaidPlan: modelConfig.requiresUserKey,
    },
  });
  if (!access.ok) {
    ws.send(JSON.stringify({ type: 'error', code: access.code, message: access.message, requestId }));
    return;
  }

  if (providerMode === 'byok') {
    try {
      apiKey = await resolveGenerationCredential({
        userId,
        credentialId: apiKeyId,
        legacyApiKey: submittedApiKey,
        model: modelConfig,
        projectId,
        requestId: billingRequestId,
      });
    } catch (error: any) {
      ws.send(JSON.stringify({
        type: 'error',
        code: error?.code || 'CREDENTIAL_BROKER_ERROR',
        message: error?.message || 'The selected API key is unavailable.',
        requestId,
      }));
      return;
    }
  }

  if (!project.workspaceId) {
    console.warn(`[WebSocket] ⛔ Project ${projectId} has no workspace. Allowing generate.`);
  } else {
    if (providerMode === 'byok') {
      await ensureCreditLedger(project.workspaceId);
      await expireCredits(project.workspaceId);
    }
    const workspace = await Workspace.findById(project.workspaceId);
    if (workspace) {
      // Check workspace credit limit (if set)
      if (workspace.creditLimit && workspace.creditsConsumed >= workspace.creditLimit) {
        ws.send(JSON.stringify({ type: 'error', code: 'CREDITS_EXHAUSTED', message: `Workspace credit limit reached (${workspace.creditsConsumed}/${workspace.creditLimit}). Contact your workspace owner.`, requestId }));
        return;
      }

      const memberRecord = await WorkspaceMember.findOne({ workspaceId: project.workspaceId, userId });
      if (memberRecord && memberRecord.creditLimit !== undefined && memberRecord.creditLimit !== null) {
        // Check member credit limit
        const memberConsumed = memberRecord.creditsConsumed ?? 0;
        if (memberConsumed >= memberRecord.creditLimit) {
          ws.send(JSON.stringify({ type: 'error', code: 'MEMBER_CREDIT_LIMIT', message: `You've reached your credit limit of ${memberRecord.creditLimit} credits (${memberConsumed} consumed). Contact your workspace owner.`, requestId }));
          return;
        }
      }

      if (providerMode === 'byok') {
        const workspaceLimitRemaining = workspace.creditLimit == null
          ? Number.POSITIVE_INFINITY
          : Math.max(0, workspace.creditLimit - workspace.creditsConsumed);
        const memberLimitRemaining = memberRecord?.creditLimit == null
          ? Number.POSITIVE_INFINITY
          : Math.max(0, memberRecord.creditLimit - (memberRecord.creditsConsumed ?? 0) - (memberRecord.reservedCredits ?? 0));
        byokAvailableCredits = Math.max(0, Math.min(workspace.creditsBalance, workspaceLimitRemaining, memberLimitRemaining));
        if (byokAvailableCredits <= 0) {
          ws.send(JSON.stringify({
            type: 'error',
            code: 'CREDITS_EXHAUSTED',
            message: 'This workspace has no credits remaining for BYOK agent runtime.',
            requestId,
          }));
          return;
        }
      }

      // Check collaborator credit limit (project-level shared user, not a workspace member)
      if (!memberRecord && project.sharedWith && Array.isArray(project.sharedWith)) {
        const sharedEntry = project.sharedWith.find((s: any) => s.userId === userId);
        if (sharedEntry && sharedEntry.creditLimit !== undefined && sharedEntry.creditLimit !== null) {
          const CreditTransaction = (await import('../../models/CreditTransaction.mongoose.js')).default;
          const [debits] = await CreditTransaction.aggregate([
            { $match: { projectId: project._id, memberId: userId, type: 'consume' } },
            { $group: { _id: null, credits: { $sum: { $multiply: ['$amount', -1] } } } },
          ]);
          const consumed = debits?.credits ?? 0;
          if (consumed >= sharedEntry.creditLimit) {
            ws.send(JSON.stringify({ type: 'error', code: 'COLLABORATOR_CREDIT_LIMIT', message: `You've reached your project credit limit of ${sharedEntry.creditLimit} credits (${consumed} consumed). Contact the project owner.`, requestId }));
            return;
          }
        }
      }
    }
  }

  if (project.status === 'restoring') {
      console.warn(`[WebSocket] ⏳ Rejecting generate request because project is restoring.`);
      ws.send(JSON.stringify({ type: 'error', code: 'PROJECT_RESTORING', error: 'Please wait for the checkpoint restoration to complete.', requestId }));
      return;
  }

  const aiProjectIdStr = project.aiProjectId.toString();
  if (process.env.RUNNER_POOL_V2 === 'true' && !await recordRunnerPrompt(projectId)) {
    ws.send(JSON.stringify({ type: 'runner_status_update', state: 'draining' }));
    ws.send(JSON.stringify({ type: 'error', code: 'RUNNER_DRAINING', message: 'The preview is saving. Please retry in a moment.', requestId }));
    return;
  }
  let podStatus = viteServerManager.getPodStatus(aiProjectIdStr);

  if (isLocalMode() || process.env.RUNNER_POOL_V2 === 'true') {
    const readinessStartedAt = Date.now();
    await viteServerManager.startServer(
      path.join(GENERATED_PROJECTS_ROOT, project.projectPath),
      aiProjectIdStr,
      sessionId,
      { silent: true, broadcastUrl: false }
    );
    podStatus = viteServerManager.getPodStatus(aiProjectIdStr);
    console.log(`[WebSocket] Runner V2 generation readiness ${podStatus} in ${Date.now() - readinessStartedAt}ms.`);
  }

  if (podStatus !== 'READY') {
     console.log(`[WebSocket] ⏳ Pod NOT READY (${podStatus}). Queuing Wakeup...`);
     ws.send(JSON.stringify({ 
         type: 'error', 
         code: 'POD_NOT_READY', 
         message: 'Agent is waking up... Please wait.',
         requestId
     }));
     
     if (podStatus === 'STOPPED' && process.env.RUNNER_POOL_V2 !== 'true') {
         // Trigger wakeup
         viteServerManager.startServer(
             path.join(GENERATED_PROJECTS_ROOT, project.projectPath),
             aiProjectIdStr,
             sessionId,
             { silent: false, broadcastUrl: false } 
         );
     }
     return;
  }

  // ✅ Server-side concurrency lock: prevent multiple generate requests simultaneously
  if (isGenerationAdmissionClosed()) {
    ws.send(JSON.stringify({ type: 'error', code: 'SERVER_RESTARTING', message: 'Server is restarting. Reconnect to continue.', requestId }));
    return;
  }
  // 1. Check local pod lock (synchronous, prevents same-pod race conditions)
  if (activeRequests.has(sessionId)) {
    console.warn(`[WebSocket] ⛔ Rejecting concurrent generate request for Session (Local Lock): ${sessionId}`);
    ws.send(JSON.stringify({ type: 'error', code: 'CONCURRENT_REQUEST', error: 'An AI generation is already in progress for this session.', requestId }));
    return;
  }
  activeRequests.set(sessionId, new AbortController()); // Acquire local lock immediately

  // 2. Check and acquire Redis distributed lock atomically (prevents cross-pod race conditions)
  const acquiredDistributedLock = await setGlobalAiActiveState(sessionId, 'active');
  if (!acquiredDistributedLock) {
    console.warn(`[WebSocket] ⛔ Rejecting concurrent generate request for Session (Redis Lock): ${sessionId}`);
    activeRequests.delete(sessionId); // rollback local lock
    ws.send(JSON.stringify({ type: 'error', code: 'CONCURRENT_REQUEST', error: 'An AI generation is already in progress for this session.', requestId }));
    return;
  }

  let revenueUsdPerCredit: number | undefined;
  if (providerMode === 'platform' && project.workspaceId) {
    try {
      const reservation = await reserveCredits({
        workspaceId: project.workspaceId,
        memberId: userId,
        projectId: project._id,
        requestId: billingRequestId,
      });
      revenueUsdPerCredit = reservation.revenueUsdPerCredit;
    } catch (error: any) {
      activeRequests.delete(sessionId);
      await clearGlobalAiActiveState(sessionId);
      ws.send(JSON.stringify({
        type: 'error',
        code: error?.code ?? 'CREDITS_EXHAUSTED',
        message: error?.message ?? 'Unable to reserve credits for this request.',
        requestId,
      }));
      return;
    }
  }

  if (replay) {
    try {
      const checkpointId = await findReplayCheckpoint(aiProjectIdStr, sessionId, replay.requestId, userId, project.creatorId || project.userId);
      if (!checkpointId) throw new Error('Missing replay baseline');
      const fence = {
        _id: project._id,
        status: 'active',
        lastCheckpointId: checkpointId,
        checkpointRestoreCheckpointId: checkpointId,
        checkpointRestoreOperationId: replay.operationId,
        checkpointRestoreStatus: 'succeeded',
        checkpointRestoreReplayRequestId: replay.requestId,
        checkpointRestoreReplayActorId: userId,
      };
      const current = await ProjectMetadata.findOne(fence).select('draftCheckpointRevision').lean();
      if (!current || (current.draftCheckpointRevision && (await RemoteExecutionService.sourceState(aiProjectIdStr)).revision !== current.draftCheckpointRevision)) {
        throw new Error('Replay source changed');
      }
      const claim = await ProjectMetadata.updateOne(fence, { $unset: { checkpointRestoreReplayRequestId: 1, checkpointRestoreReplayActorId: 1 } });
      if (claim.modifiedCount !== 1) throw new Error('Replay already claimed');
    } catch {
      activeRequests.delete(sessionId);
      await clearGlobalAiActiveState(sessionId);
      if (providerMode === 'platform' && project.workspaceId) await releaseCreditReservation(billingRequestId);
      ws.send(JSON.stringify({ type: 'error', code: 'MESSAGE_REPLAY_INVALID', message: 'The restored version is no longer ready to replay. Open the original message and try again.', requestId }));
      return;
    }
  }

  // Persist the accepted Build model independently of usage accounting so
  // BYOK and direct Build requests remain auditable alongside Plan builds.
  // Metadata failure must not strand the already-acquired generation lock.
  try {
    await ProjectMetadata.updateOne(
      { _id: project._id },
      {
        $set: {
          lastGenerationModel: normalizedModelId,
          lastGenerationProviderMode: providerMode,
          lastGenerationAt: new Date(),
        },
      },
    );
  } catch (error) {
    console.warn(`[WebSocket] Failed to persist generation model metadata for ${projectId}:`, error);
  }

  // Older clients can reconnect without the newer boolean flag. Infer the
  // internal approved-plan request from its persisted planning state and
  // marker so the full plan is never emitted as a giant chat bubble.
  const hasApprovedPlanMarker = typeof prompt === 'string' && prompt.includes('Approved implementation plan:');
  const isApprovedPlanState = Boolean(project.planningPlan) &&
    ['approved', 'building'].includes(project.planningStatus || '');
  const isApprovedPlanBuild = !replay && (approvedPlanBuild === true
    ? isApprovedPlanState
    : isApprovedPlanState && hasApprovedPlanMarker);
  if (isApprovedPlanBuild) {
    await ProjectMetadata.updateOne({ _id: project._id }, { $set: { planningStatus: 'building' } });
  } else {
    // Normal prompts are visible conversation turns. Approved-plan context is
    // internal model input and must not be duplicated as a giant user bubble.
    sendToSession(sessionId, {
      type: 'new_message',
      message: {
        role: 'user',
        parts: [{ text: prompt }],
        requestId,
        authorId: userId,
        connectorIds,
        replayOfRequestId: replay?.requestId,
        ...(securityRepairId || dataSetup ? { stepId: `protected-build-${requestId}` } : {}),
        timestamp: new Date().toISOString(),
        files
      }
    });
  }

  const hasSuccessfulBuild = hasBuiltProjectPreview(project);
  ws.send(JSON.stringify({ 
     type: 'status_update', 
     status: `AI working with ${modelConfig.name}...`,
     hasSuccessfulBuild
  }));

  console.log(`[WebSocket] 🚀 Dispatching to Orchestrator... (Model: ${normalizedModelId})`);
  void recordGenerationStart(String(project._id), billingRequestId, userId)
    .catch(() => console.warn('[Operations] Generation start could not be recorded'));
  trackGeneration(generateAdvancedResponse(
    prompt,
    sessionId,
    aiProjectIdStr,
    project.projectPath,
    files,
    ws,
    viteServerManager, 
    userId,
    normalizedModelId,
    hasSuccessfulBuild,
    apiKey,
    project.workspaceId ? {
      requestId: billingRequestId,
      workspaceId: project.workspaceId.toString(),
      providerMode,
      memberId: userId,
      projectId: project._id.toString(),
      availableCredits: byokAvailableCredits,
      revenueUsdPerCredit,
    } : undefined,
    dataSetup,
    isApprovedPlanBuild,
    securityRepairId,
    requestId,
    replay?.requestId,
    connectorIds,
    data.payload.reasoningEffort,
  ).catch((e) => {
     console.error('[WebSocket] 💥 Critical AI Orchestrator Error:', e);
     ws.send(JSON.stringify({ type: 'error', message: 'AI Generation Failed' }));
  }).finally(async () => {
    if (!isApprovedPlanBuild) return;
    try {
      await ProjectMetadata.updateOne(
        { _id: project._id, planningStatus: 'building' },
        { $set: { planningStatus: 'approved' } },
      );
    } catch (error) {
      console.error('[WebSocket] Failed to settle approved plan build state:', error);
    }
  }));
}
