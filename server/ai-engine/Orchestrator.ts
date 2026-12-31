// File: server/ai-engine/Orchestrator.ts
import { projectConnectorNames, type ProjectConnectorId } from '../../src/lib/builder/connectors.js';
import 'dotenv/config';
import * as path from 'path';
import * as fs from 'fs/promises';
import { WebSocket } from 'ws';
import { ChatHistoryManager } from '../chat-history.js';
import { EnhancedToolManager } from '../tools/EnhancedToolManager.js';
import { scheduleWebBuild } from '../build.js';
import { EnhancedLangGraphService } from '../services/EnhancedLangGraphService.js';
import { getProjectRoot, createPathResolver, GENERATED_PROJECTS_ROOT } from '../utils/pathUtils.js';
import { ViteServerManager } from '../services/vite/ViteServerManager.js';
import { sendToSession } from '../services/SocketManager.js';
import { ErrorLayer } from './types.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { DEFAULT_MODEL_STRING } from '../config/llm_models.js';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import {
  resolveAgentAttachmentPath,
  RUNNER_ATTACHMENT_DIRECTORY,
  toRunnerRelativePath,
} from '../services/attachmentPath.js';

import { advancedRequestManager, errorRecovery, activeRequests } from './index.js';
import { streamWithAdvancedLangGraph } from './StreamHandler.js';
import { attachmentImageUrl } from './attachmentImage.js';
import { clearGlobalAiActiveState, identifyGlobalAiRequest } from '../services/SocketManager.js';
import { getModelConfig, getProviderDisplayName, isByokModel, platformModelKeyName } from '../config/llm_models.js';
import { TokenUsage } from '../models/TokenUsage.mongoose.js';
import Workspace from '../models/Workspace.mongoose.js';
import { chargeBuildImageUsage, chargeByokRuntime, releaseCreditReservation, settleCreditReservation } from '../billing/creditService.js';
import { BUILD_REVENUE_USD_PER_CREDIT, creditsForBuildCost, estimatedBuildComputeUsd } from '../billing/buildPricing.js';
import { platformCreditValueUsd } from '../billing/runCreditValue.js';
import { createBuildUsageMeter } from '../billing/buildUsageMeter.js';
import { calculateByokMaxRuntimeMs, roundCredits } from '../billing/runtimePricing.js';
import { createRunnerWorkLease } from '../services/runners/RunnerPresenceService.js';
import { isDeterministicLocalProvider } from '../local/provider.js';
import { isGenerationShutdownStarted, isServerShutdownAbort } from '../services/generationLifecycle.js';
import { authorizeSupabaseExampleImport, closeSupabaseExampleImport } from '../services/supabase/SupabaseExampleImportGrant.js';
import type { SupabaseDataSetupRequest, SupabaseExampleImportCapability } from '../services/supabase/SupabaseExampleImport.js';
import { getFirstBuildBackendGuidance } from '../services/app-database/guidance.js';
import { websiteImportIdFromPrompt } from '../../src/lib/builder/website-import.js';
import { prepareWebsiteReferenceBuild } from '../services/website-import/build.js';
import { isSupabaseRetry, supabaseGenerationPolicy, type GenerationDatabaseMode } from '../services/supabase/generation-policy.js';
import { generationFailureMessage, unfinishedBuildMessage, persistServerInterruption, SERVER_INTERRUPTION_MESSAGE } from './generationFailure.js';
import { attemptedAppBuild, hasPriorAppContentEvidence } from '../services/generationFinalization.js';
import { finishDirectCodeBatch, persistProjectDraft, refreshProjectDraft } from '../services/ProjectDraftService.js';
import { trackGeneration } from '../services/generationLifecycle.js';
import BuilderRunRevision from '../models/BuilderRunRevision.mongoose.js';
import { builderRunTitle, waitingForStripe, waitingForShopify, waitingForResend } from '../services/builderRunTitle.js';

// ... (Interfaces remain the same) ...
interface ExecutionEnvironment {
  projectDir: string;
  serverRoot: string;
  pathResolver: any;
  chatHistory: ChatHistoryManager;
  enhancedToolManager: EnhancedToolManager;
  systemInstruction: string;
  apiKey: string;
}

interface MessageContext {
  finalUserMessage: any; 
  historyFilesMetadata: any[];
}

const scheduleApkBuild = async () => {}; 

export async function generateAdvancedResponse(
  userPrompt: string,
  sessionId: string,
  aiProjectId: string,
  projectPath: string,
  uploadedFiles: any[] | undefined,
  ws: WebSocket,
  viteServerManager?: ViteServerManager,
  userId?: string,
  modelName: string = DEFAULT_MODEL_STRING,
  hasSuccessfulBuild: boolean = false,
  userProvidedApiKey?: string,
  billingContext?: {
    requestId: string;
    workspaceId: string;
    memberId: string;
    projectId: string;
    providerMode: 'platform' | 'byok';
    availableCredits?: number;
    revenueUsdPerCredit?: number;
  },
  dataSetup?: SupabaseDataSetupRequest,
  approvedPlanBuild = false,
  securityRepairId?: string,
  clientRequestId?: string,
  replayOfRequestId?: string,
  connectorIds?: ProjectConnectorId[],
  reasoningEffort?: unknown,
): Promise<void> {
    // A handler accepted before shutdown can still be awaiting its reservation.
    // Release that reservation without starting new tool work during the drain.
    if (isGenerationShutdownStarted()) {
        activeRequests.delete(sessionId);
        await clearGlobalAiActiveState(sessionId);
        if (billingContext?.providerMode === 'platform') await releaseCreditReservation(billingContext.requestId);
        return;
    }
    // ... (No changes to generateAdvancedResponse logic until executeCleanup) ...
    const requestContext = advancedRequestManager.createRequest(
        sessionId,
        userPrompt,
        aiProjectId, 
        uploadedFiles,
        undefined,
        clientRequestId,
    );
    const requestId = requestContext.id;
    const startedAt = new Date();
    let beforeCheckpointId: string | undefined;
    let creditsUsed: number | undefined;
    const abortController = requestContext.abortController; 
    let requestSucceeded = false;
    let requestHistory: ChatHistoryManager | undefined;
    let byokActiveStartedAt: number | null = null;
    let byokCreditTimer: ReturnType<typeof setTimeout> | null = null;
    let byokCreditLimitReached = false;
    const workLease = process.env.RUNNER_POOL_V2 === 'true'
        ? createRunnerWorkLease(aiProjectId, requestId, 'generation')
        : null;
    let workRefresh: Promise<void> | undefined;
    let workLeaseTimer: ReturnType<typeof setInterval> | null = null;
    
    try {
        if ('setMaxListeners' in abortController.signal) {
            (abortController.signal as any).setMaxListeners(100);
        }
    } catch (e) { }

        const abortSignal = abortController.signal;
        let exampleImportCapability: SupabaseExampleImportCapability | undefined;
        let revokeExamples: (() => Promise<void>) | undefined;
    
        activeRequests.set(sessionId, abortController);
        let stopLeaseRenewal: (() => void) | undefined;
        
    console.log(`\n🚀 [Orchestrator] Starting Request [${requestId}] | Session: ${sessionId}`);
    try {
        stopLeaseRenewal = await identifyGlobalAiRequest(sessionId, requestId, () => abortController.abort('generation_lease_lost'));
        if (workLease) {
            await workLease.refresh();
            workLeaseTimer = setInterval(() => {
                workRefresh ??= workLease.refresh()
                    .catch(() => console.error('[Orchestrator] Runner work lease refresh failed'))
                    .finally(() => { workRefresh = undefined; });
            }, 15_000);
        }
        let retryingSupabase = false;
        if (/\b(?:continue|retry|try again|go ahead|resume)\b/i.test(userPrompt) && userPrompt.length < 100) {
            requestHistory = new ChatHistoryManager(sessionId);
            await requestHistory.loadFromDatabase();
            const lastReply = requestHistory.getHistory().findLast(message => message.role === 'assistant');
            retryingSupabase = isSupabaseRetry(userPrompt, lastReply?.content);
        }
        const backend = await supabaseGenerationPolicy(aiProjectId, userId, userPrompt, dataSetup?.copyExamples === true || retryingSupabase);
        if (backend.blocked) {
            if (!requestHistory) {
                requestHistory = new ChatHistoryManager(sessionId);
                await requestHistory.loadFromDatabase();
            }
            if (!approvedPlanBuild) requestHistory.addMessage('human', userPrompt, { requestId, authorId: userId, replayOfRequestId, connectorIds });
            requestHistory.addMessage('assistant', backend.blocked, { requestId, stepId: `build-clarification-${requestId}` });
            await requestHistory.saveToDatabase();
            sendToSession(sessionId, { type: 'stream_chunk', requestId, data: { type: 'content', content: backend.blocked, clarification: true } });
            sendToSession(sessionId, { type: 'stream_done', requestId });
            advancedRequestManager.completeRequest(requestId, true);
            requestSucceeded = true;
            return;
        }
        if (securityRepairId) {
            const { admitSecurityRepair } = await import('../services/app-security/repairs.js');
            await admitSecurityRepair(securityRepairId, userId, sessionId);
        }
        advancedRequestManager.updateRequestStatus(requestId, 'processing', { hasSuccessfulBuild });
        
        await validateRequest(requestId, userPrompt, uploadedFiles || [], aiProjectId);

        if (abortSignal.aborted) throw new Error('AbortError');

        await finishDirectCodeBatch(aiProjectId, sessionId);
        const firstBuildBackend = backend.mode === 'bump' ? await getFirstBuildBackendGuidance(aiProjectId, userId, hasSuccessfulBuild, { abortSignal }) : null;

        if (dataSetup?.copyExamples === true) {
            exampleImportCapability = await authorizeSupabaseExampleImport(aiProjectId, userId, requestId);
            let revoking: Promise<void> | undefined;
            const capability = exampleImportCapability;
            revokeExamples = () => revoking ||= closeSupabaseExampleImport(capability).catch(error => { revoking = undefined; throw error; });
            abortSignal.addEventListener('abort', () => { void revokeExamples!().catch(() => console.error('[Orchestrator] Example import authorization close failed')); }, { once: true });
            if (abortSignal.aborted) { await revokeExamples(); throw new Error('AbortError'); }
        }

        const env = await prepareExecutionEnvironment(
            requestId, 
            sessionId, 
            projectPath, 
            viteServerManager,
            modelName,
            userProvidedApiKey,
            userId,
            exampleImportCapability,
            approvedPlanBuild,
            backend.mode,
        );
        requestHistory = env.chatHistory;
        env.enhancedToolManager.baseToolManager.setCreatorRequest(userPrompt, abortController, requestId);
        const websiteImportId = websiteImportIdFromPrompt(userPrompt);
        if (websiteImportId) await prepareWebsiteReferenceBuild(aiProjectId, websiteImportId, hasSuccessfulBuild);
        try {
            await persistProjectDraft(aiProjectId, sessionId);
            beforeCheckpointId = (await ProjectMetadata.findOne({ aiProjectId })
                .select('lastCheckpointId').lean())?.lastCheckpointId;
        } catch {
            console.warn('[Orchestrator] Run baseline checkpoint could not be verified.');
        }
        env.enhancedToolManager.baseToolManager.getTool('prepare_app_images')?.configureRequestId(requestId);
        let restoredImageDecision = false;
        let hasExistingAppContent = false;
        if (!hasSuccessfulBuild) {
            const imageTool = env.enhancedToolManager.baseToolManager.getTool('prepare_app_images');
            restoredImageDecision = await imageTool?.restoreFirstBuildDecision() === true;
            const previousHistory = env.chatHistory.getHistory();
            if (hasPriorAppContentEvidence(previousHistory)) {
                hasExistingAppContent = Boolean((await RemoteExecutionService.readFile(aiProjectId, 'src/App.tsx').catch(() => '')).trim());
            }
            if (!restoredImageDecision) imageTool?.configureFirstBuildPlanner({
                prompt: previousHistory.find(message => message.role === 'human')?.content || userPrompt,
                modelId: modelName,
                apiKey: env.apiKey,
                conversationId: aiProjectId,
                reasoningEffort,
            });
        }

        if (firstBuildBackend) {
            env.systemInstruction += `\n\n=== TRUSTED FIRST-BUILD BACKEND STATE: ${firstBuildBackend.status} ===\n${firstBuildBackend.instructions}`;
        }
        if (backend.mode !== 'bump') {
            env.systemInstruction += backend.mode === 'supabase'
                ? '\n\nThis project uses its connected Supabase backend. Follow the Supabase tool results for requested data and sign-in changes.'
                : '\n\nPreserve this project’s Supabase backend. Its connector is unavailable for setup. Continue only changes independent of the backend.';
        }

        if (securityRepairId) {
          env.systemInstruction += `\n\nThis turn has an owner-confirmed security repair selection (${securityRepairId}). First call get_app_security_findings with repairId:"${securityRepairId}". Fetch evidence with manage_app_security_finding before making focused changes; follow those tool results. Do not start another paid scan automatically.`;
        }

        if (connectorIds?.length) {
          env.systemInstruction += '\n\nSelected connector context: ' + connectorIds.map(id => projectConnectorNames[id]).join(', ') + '. Use only if needed for the user’s request.';
        }

        const msgContext = await processUserMessage(requestId, userPrompt, aiProjectId, getModelConfig(modelName).supportsImageInput !== false, uploadedFiles);

        env.chatHistory.addMessage('human', userPrompt, {
            files: msgContext.historyFilesMetadata, requestId, authorId: userId, replayOfRequestId, connectorIds,
            stepId: approvedPlanBuild || securityRepairId || dataSetup ? `protected-build-${requestId}` : undefined,
        });
        await env.chatHistory.saveToDatabase();

        advancedRequestManager.updateRequestStatus(requestId, 'streaming', { hasSuccessfulBuild });        
        const service = new EnhancedLangGraphService(
            env.apiKey,
            env.enhancedToolManager,
            { 
              projectDir: env.projectDir, 
              aiProjectId,
              serverRoot: env.serverRoot, 
              pathResolver: env.pathResolver 
            },
            env.pathResolver,
            sessionId,
            modelName,
            undefined,
            metadata => advancedRequestManager.updateRequestStatus(requestId, 'streaming', metadata),
            !hasSuccessfulBuild && !restoredImageDecision && !hasExistingAppContent,
            !approvedPlanBuild && !securityRepairId,
            billingContext?.providerMode === 'platform' ? createBuildUsageMeter({
              ...billingContext, aiProjectId, sessionId, modelName: getModelConfig(modelName).id, userPrompt, startedAt,
            }) : undefined,
            reasoningEffort,
        );

        if (billingContext?.providerMode === 'byok') {
            byokActiveStartedAt = Date.now();
            const maxRuntimeMs = calculateByokMaxRuntimeMs(billingContext.availableCredits ?? 0);
            if (maxRuntimeMs > 0 && maxRuntimeMs <= 2_147_483_647) {
                byokCreditTimer = setTimeout(() => {
                    byokCreditLimitReached = true;
                    abortController.abort();
                }, maxRuntimeMs);
            }
        }

        env.systemInstruction += websiteImportId
          ? '\n\nThis is a reviewed website import. Its saved source assets supply the image decision. Read the approved pages and stage assets with the website import tools; do not generate images or fetch source URLs. Use build_project directly after source changes. Preserve existing routes and user edits.'
          : hasSuccessfulBuild || hasExistingAppContent || restoredImageDecision
          ? '\n\nThis project already has app content. For questions, answer without changing the app. Generate or edit images only when the request or an image-specific failure needs them; unrelated repairs require no image work.'
          : '\n\nThis project has not completed a durable build. For questions, answer without changing the app. If you start building the app, call prepare_app_images with {} after writing initial app content and before build_project; it selects zero to eight matching image slots from the creator request.';
        if (approvedPlanBuild) {
          env.systemInstruction += '\n\nAn approved Plan supplies the image decision. After writing the initial app content, call prepare_app_images with {} to use its saved slots; do not invent a second catalog.';
        }
        if (restoredImageDecision && !websiteImportId) {
          env.systemInstruction += '\n\nThe initial app image decision is already complete and restored. Preserve existing imagery; repairing or verifying this app does not require another image decision. prepare_app_images with {} can return the saved decision when needed.';
        } else if (hasExistingAppContent) {
          env.systemInstruction += '\n\nApp content already exists from an earlier attempt. Repair or verify it without image work unless the request or failure concerns images. Image tools remain available when relevant; no new image decision or gratuitous component rewrite is required.';
        }

        await streamWithAdvancedLangGraph(
            service,
            env.chatHistory,
            msgContext.finalUserMessage, 
            env.systemInstruction,
            (data) => sendToSession(sessionId, data),
            requestId,
            errorRecovery,
            {
              userId,
              aiProjectId,
              workspaceId: billingContext?.workspaceId,
              userPrompt,
              sessionId,
              billingRequestId: billingContext?.requestId,
              providerMode: billingContext?.providerMode,
            },
            abortSignal 
        );
        
        if (!abortSignal.aborted) {
            const completedRequest = advancedRequestManager.getRequest(requestId);
            if (
                !waitingForStripe(env.chatHistory.getHistory(), requestId) &&
                !waitingForShopify(env.chatHistory.getHistory(), requestId) &&
                !waitingForResend(env.chatHistory.getHistory(), requestId) &&
                (completedRequest?.metadata.buildDetected === true || (completedRequest?.metadata.sourceRevision || 0) > 0) &&
                (completedRequest?.metadata.buildSucceeded !== true ||
                 ((completedRequest.metadata.sourceRevision || 0) > 0 && completedRequest.metadata.verifiedSourceRevision !== completedRequest.metadata.sourceRevision))
            ) {
                throw new Error(
                    unfinishedBuildMessage(completedRequest?.metadata.lastBuildFailure),
                );
            }
            console.log(`[Orchestrator] [${requestId}] Stream completed successfully.`);
            sendToSession(sessionId, { type: 'stream_done', requestId });
            advancedRequestManager.completeRequest(requestId, true);
            requestSucceeded = true;
        } else {
             throw new Error('AbortError');
        }

    } catch (error: any) {
        if (error.name === 'AbortError' || error.message.includes('AbortError') || abortSignal.aborted) {
            if (byokCreditLimitReached) {
                sendToSession(sessionId, {
                    type: 'error',
                    code: 'CREDITS_EXHAUSTED',
                    error: 'BYOK agent runtime stopped because the workspace ran out of credits.',
                });
            }
            console.log(`[Orchestrator] [${requestId}] 🛑 Request aborted.`);
            if (isServerShutdownAbort(abortSignal)) {
                const message = requestHistory ? await persistServerInterruption(requestHistory, requestId) : SERVER_INTERRUPTION_MESSAGE;
                sendToSession(sessionId, { type: 'error', code: 'SERVER_RESTARTING', error: message });
            } else if (abortSignal.reason === 'generation_lease_lost') {
                sendToSession(sessionId, { type: 'error', requestId, error: 'The build lost its active session. Please retry.' });
            } else {
                sendToSession(sessionId, { type: 'status_update', status: '🛑 AI generation stopped by user.' });
            }
            sendToSession(sessionId, { type: 'stream_done', requestId }); 
            advancedRequestManager.updateRequestStatus(requestId, 'cancelled');
        } else {
            console.error(`[Orchestrator] [${requestId}] ❌ FATAL ERROR:`, error);
            await handleTopLevelError(requestId, sessionId, error, requestHistory);
        }
    } finally {
        if (revokeExamples) await revokeExamples().catch(() => console.error('[Orchestrator] Example import authorization close failed'));
        if (byokCreditTimer) clearTimeout(byokCreditTimer);
        const byokRuntimeMs = byokActiveStartedAt == null ? 0 : Math.max(0, Date.now() - byokActiveStartedAt);
        const isAborted = abortSignal.aborted;
        const requestMetadata = advancedRequestManager.getRequest(requestId)?.metadata;
        const previewWorkStarted = attemptedAppBuild(requestMetadata);
        const outcome = requestSucceeded ? 'completed' : isAborted ? 'cancelled' : 'failed';
        const title = requestHistory && builderRunTitle(requestHistory.getHistory(), requestId, outcome, previewWorkStarted, Boolean(securityRepairId));
        let draftSaved = !previewWorkStarted;
        let savedSourceRevision: string | undefined;
        let afterCheckpointId: string | undefined;
        if (!isAborted) {
            abortController.abort(); 
        }
        // Keep the distributed activity marker until recovery-critical cleanup is done.
        try {
            // Keep the request recoverable until its source checkpoint finishes.
            // Static bundling/upload runs outside the generation/chat lock.
            const cleanup = await executeCleanup(requestId, sessionId, aiProjectId, previewWorkStarted, title);
            draftSaved = cleanup.saved;
            savedSourceRevision = cleanup.revision;
            afterCheckpointId = cleanup.checkpointId;
            if (billingContext?.providerMode === 'platform') {
              const totals = await TokenUsage.aggregate<{ providerCost: number; billableCost: number }>([
                { $match: { requestId: billingContext.requestId, providerMode: 'platform' } },
                { $group: {
                  _id: null, providerCost: { $sum: '$cost' },
                  billableCost: { $sum: { $ifNull: ['$billableModelCostUsd', '$cost'] } },
                } },
              ]);
              const { providerCost = 0, billableCost = 0 } = totals[0] ?? {};
              if (billableCost > 0) {
                const estimatedComputeUsd = estimatedBuildComputeUsd(Date.now() - startedAt.getTime());
                const settled = await settleCreditReservation({
                  requestId: billingContext.requestId,
                  actualCredits: creditsForBuildCost(billableCost + estimatedComputeUsd, billingContext.revenueUsdPerCredit),
                  estimatedCostUsd: providerCost, estimatedComputeUsd,
                  model: modelName,
                  sessionId,
                });
                creditsUsed = settled?.actualCredits;
                await TokenUsage.updateMany(
                  { requestId: billingContext.requestId, providerMode: 'platform' },
                  { $set: { platformCreditsUsed: 0 } },
                );
                await TokenUsage.findOneAndUpdate(
                  { requestId: billingContext.requestId, providerMode: 'platform' },
                  { $set: { platformCreditsUsed: settled?.actualCredits ?? 0 } },
                  { sort: { timestamp: 1 } },
                );
              } else {
                await releaseCreditReservation(billingContext.requestId);
              }
            } else if (billingContext?.providerMode === 'byok' && byokRuntimeMs > 0) {
              const charge = await chargeByokRuntime({
                requestId: billingContext.requestId,
                workspaceId: billingContext.workspaceId,
                memberId: billingContext.memberId,
                projectId: billingContext.projectId,
                runtimeMs: byokRuntimeMs,
                model: modelName,
              });
              await TokenUsage.updateMany(
                { requestId: billingContext.requestId, providerMode: 'byok' },
                { $set: { builderRuntimeUsed: charge.runtimeMinutes } },
              );
              creditsUsed = charge.chargedCredits;
              if (charge.exhausted && !byokCreditLimitReached) {
                sendToSession(sessionId, {
                  type: 'error',
                  code: 'CREDITS_EXHAUSTED',
                  error: 'The workspace credit balance was exhausted while charging BYOK agent runtime.',
                });
              }
            }
            if (billingContext) {
              // The image tools use Bump's Gemini key for both platform and BYOK builds.
              const images = await chargeBuildImageUsage({ ...billingContext, requestId });
              if (images.chargedCredits > 0) creditsUsed = roundCredits((creditsUsed ?? 0) + images.chargedCredits);
              if (creditsUsed !== undefined || billingContext.providerMode === 'platform') {
                const workspace = await Workspace.findById(billingContext.workspaceId).select('creditsBalance creditsConsumed');
                if (workspace) sendToSession(sessionId, {
                  type: 'credits_updated',
                  data: {
                    creditsBalance: workspace.creditsBalance,
                    creditsConsumed: workspace.creditsConsumed,
                    creditsRemaining: workspace.creditsBalance,
                  },
                });
              }
              if (images.chargedCredits < images.requestedCredits) {
                console.warn(`[Credits] Image charge partially covered for build ${requestId}: ${images.chargedCredits}/${images.requestedCredits}`);
              }
            }
        } finally {
            let runCard: { title: string; savedSource: boolean } | undefined;
            if (requestHistory) {
                const creditValue = billingContext?.providerMode === 'platform'
                    ? platformCreditValueUsd(creditsUsed, billingContext.revenueUsdPerCredit ?? BUILD_REVENUE_USD_PER_CREDIT)
                    : null;
                await BuilderRunRevision.updateOne({ projectId: aiProjectId, requestId }, {
                    $setOnInsert: {
                        sessionId, startedAt, finishedAt: new Date(), beforeCheckpointId,
                        title,
                        afterCheckpointId,
                        sourceRevision: afterCheckpointId ? savedSourceRevision : undefined,
                        outcome,
                        firstGeneration: !hasSuccessfulBuild && outcome === 'completed' && requestMetadata?.buildSucceeded === true && draftSaved,
                        generatedBy: userId,
                        creditsUsed,
                        platformCreditValueUsd: creditValue,
                    },
                }, { upsert: true }).then(result => {
                    if (title && result.upsertedCount) runCard = {
                        title, savedSource: outcome === 'completed' && Boolean(afterCheckpointId && afterCheckpointId !== beforeCheckpointId),
                    };
                }).catch(() => console.warn('[Orchestrator] Run history could not be recorded.'));
            }
            if (workLeaseTimer) clearInterval(workLeaseTimer);
            await workRefresh;
            if (workLeaseTimer && workLease) await workLease.release().catch(() => console.error('[Orchestrator] Runner work lease release failed'));
            stopLeaseRenewal?.();
            if (activeRequests.get(sessionId) === abortController) activeRequests.delete(sessionId);
            await clearGlobalAiActiveState(sessionId, stopLeaseRenewal ? requestId : null).catch(e =>
                console.error("Failed to clear global state", e)
            );
            sendToSession(sessionId, { type: 'generation_settled', requestId, draftSaved, runCard, hasSuccessfulBuild: requestMetadata?.buildSucceeded === true || hasSuccessfulBuild });
            if (draftSaved && previewWorkStarted && requestMetadata?.buildSucceeded === true && !isGenerationShutdownStarted()) {
                void trackGeneration(refreshProjectDraft(aiProjectId, { requestId })).catch(() => console.warn('[Orchestrator] Run static preview will retry in the background.'));
            }
        }
    }
}

// ... (Helper functions validateRequest, prepareExecutionEnvironment, processUserMessage, handleTopLevelError remain same) ...

async function validateRequest(requestId: string, userPrompt: string, uploadedFiles: any[], aiProjectId: string) {
    const validationResult = await errorRecovery.handleError(
        new Error('Initial parameter validation check'),
        requestId,
        ErrorLayer.PARAMETER_VALIDATION,
        { userPrompt, uploadedFiles, projectId: aiProjectId }
    );
    if (!validationResult.recovered && validationResult.escalate) {
        throw new Error('Parameter validation failed after all recovery attempts');
    }
}

async function prepareExecutionEnvironment(  
  requestId: string,  
  sessionId: string,  
  rawProjectPath: string,  
  viteServerManager?: ViteServerManager,  
  modelName?: string,
  userProvidedApiKey?: string,
  userId?: string,
  exampleImportCapability?: SupabaseExampleImportCapability,
  approvedPlanBuild = false,
  databaseMode: GenerationDatabaseMode = 'bump',
): Promise<ExecutionEnvironment> {  
    
  const projectRoot = getProjectRoot();  
  let projectDir = rawProjectPath;  
  if (!path.isAbsolute(rawProjectPath)) {  
    projectDir = path.join(GENERATED_PROJECTS_ROOT, rawProjectPath);  
  }  
  const pathResolver = createPathResolver(projectDir);  
  
  const chatHistory = new ChatHistoryManager(sessionId);  
  await chatHistory.loadFromDatabase();  
  
  const enhancedToolManager = new EnhancedToolManager(  
    projectDir,  
    scheduleWebBuild,  
    scheduleApkBuild,   
    () => chatHistory,  
    sessionId,  
    pathResolver,  
    viteServerManager,
    userId,
    exampleImportCapability,
    approvedPlanBuild,
    databaseMode,
  );  
  await enhancedToolManager.initialize();  
  
  let systemInstruction = '';  
  try {  
    const systemPromptPath = path.join(process.cwd(), 'server', 'prompts', 'react_vite_system.md');  
    const contextPromptPath = path.join(process.cwd(), 'server', 'prompts', 'react_vite_context.md');  
    const systemPrompt = await fs.readFile(systemPromptPath, 'utf-8');  
    const contextPrompt = await fs.readFile(contextPromptPath, 'utf-8');  
    const processedSystemPrompt = systemPrompt.replace(/{PROJECT_DIRECTORY}/g, projectDir);  
    systemInstruction = `${processedSystemPrompt}\n\n---\n\n${contextPrompt}`;  
  } catch (error) {  
    console.warn(`[${requestId}] ⚠️ Prompt load failed, using fallback.`);  
    systemInstruction = `You are an expert React and Vite web developer... (fallback)`;  
  }  
  
  // ✅ ADD API KEY SELECTION LOGIC HERE  
  let apiKey: string;  
  console.log(`[Orchestrator] 🔑 Credential selection: userCredential=${!!userProvidedApiKey}, modelName=${modelName}`);
  if (isDeterministicLocalProvider() && !(modelName && isByokModel(modelName))) {
    apiKey = 'local-deterministic-platform';
  } else if (userProvidedApiKey) {
    console.log('[Orchestrator] 🔑 Using brokered user credential');
    apiKey = userProvidedApiKey;
  } else if (modelName && isByokModel(modelName)) {
    const providerName = getProviderDisplayName(getModelConfig(modelName).provider);
    console.log(`[Orchestrator] ❌ No user key for ${providerName} model`);
    throw new Error(`${providerName} API key required. Please add your ${providerName} API key in the chat panel settings to use this model.`);
  } else {  
    const keyName = platformModelKeyName(getModelConfig(modelName));
    apiKey = process.env[keyName]?.trim() || '';
    if (!apiKey) {  
      throw new Error(`The ${getProviderDisplayName(getModelConfig(modelName).provider)} platform key is unavailable.`);
    }  
  }  
  
  return {  
    projectDir,  
    serverRoot: projectRoot,  
    pathResolver: { baseDir: projectDir, projectDir },  
    chatHistory,  
    enhancedToolManager,  
    systemInstruction,  
    apiKey: apiKey,  
  };  
}

// ... (other imports)

async function processUserMessage(
    requestId: string, 
    userPrompt: string, 
    aiProjectId: string,
    supportsImageInput: boolean,
    uploadedFiles?: any[]
): Promise<MessageContext> {
    let finalUserMessage: any = userPrompt;
    const historyFilesMetadata: any[] = [];

    if (uploadedFiles && uploadedFiles.length > 0) {
        const messageParts: any[] = [{ type: 'text', text: userPrompt }];
        const attachmentNotes: string[] = [];
        const imageCount = uploadedFiles.filter(file => String(file?.mimeType || file?.type || '').startsWith('image/')).length;
        for (const file of uploadedFiles) {
            try {
                const stableFilename =
                    file.filename ||
                    String(file.url || '')
                        .split('?')[0]
                        .replaceAll('\\', '/')
                        .split('/')
                        .pop() ||
                    file.name;
                const requestedPath =
                    file.path ||
                    `${RUNNER_ATTACHMENT_DIRECTORY}/${stableFilename}`;
                let agentPath = toRunnerRelativePath(requestedPath);
                let base64Data: string | undefined;

                const mimeType = file.mimeType || file.type || '';
                if (mimeType.startsWith('image/')) try {
                    base64Data = await RemoteExecutionService.readFile(aiProjectId, agentPath, 'base64');
                } catch (readError) {
                    try {
                        const availablePaths = await RemoteExecutionService.listFiles(aiProjectId, RUNNER_ATTACHMENT_DIRECTORY);
                        const resolvedPath = resolveAgentAttachmentPath(agentPath, availablePaths);
                        if (resolvedPath === agentPath) throw readError;
                        agentPath = resolvedPath;
                        base64Data = await RemoteExecutionService.readFile(aiProjectId, agentPath, 'base64');
                        console.log(`[${requestId}] Resolved historical attachment ${stableFilename} to ${agentPath}`);
                    } catch (fallbackError) {
                        console.error(`[${requestId}] Failed to fetch attachment ${stableFilename} from agent:`, fallbackError);
                    }
                }

                let imageAttached = false;
                if (base64Data && supportsImageInput) {
                    try {
                        const url = await attachmentImageUrl(base64Data, mimeType, imageCount);
                        messageParts.push({ type: 'image_url', image_url: { url } });
                        imageAttached = true;
                    } catch {
                        console.warn(`[${requestId}] Could not prepare an image copy for model input.`);
                    }
                }
                if (base64Data || !mimeType.startsWith('image/')) {
                    const visibility = base64Data && !imageAttached ? ' (project asset only; its visual content is unavailable to you)' : '';
                    attachmentNotes.push(`- "${file.name || stableFilename}" is available at /app/${agentPath}${visibility}`);
                } else {
                    attachmentNotes.push(`- The image "${file.name || stableFilename}" could not be read. Ask the user to attach it again if needed.`);
                }

                const absoluteAgentPath = `/app/${agentPath}`;
                historyFilesMetadata.push({
                    name: file.name || file.originalName || stableFilename || path.basename(agentPath),
                    url: file.url || '',
                    mimeType: file.mimeType || file.type || '',
                    filename: stableFilename,
                    path: absoluteAgentPath
                });
            } catch (loopError) {
                console.error(`[${requestId}] Unexpected error processing file metadata for ${file.path}:`, loopError);
            }
        }
        if (attachmentNotes.length > 0) {
            messageParts[0].text = `${userPrompt}\n\n[SYSTEM NOTE: Use these exact Vite pod paths for the attached files:]\n${attachmentNotes.join('\n')}`;
            if (imageCount && !supportsImageInput) {
                messageParts[0].text += '\nIf the user asks for visual analysis, explain that this model cannot see images and suggest switching to a model that accepts images.';
            }
        }
        finalUserMessage = messageParts;
    }
    return { finalUserMessage, historyFilesMetadata };
}

async function handleTopLevelError(requestId: string, sessionId: string, error: unknown, chatHistory?: ChatHistoryManager) {
    const errorMessage = generationFailureMessage(error, advancedRequestManager.getRequest(requestId)?.metadata.lastBuildFailure);
    sendToSession(sessionId, { type: 'error', requestId, error: errorMessage });
    advancedRequestManager.completeRequest(requestId, false);
    if (chatHistory) {
        try {
            chatHistory.addMessage('assistant', errorMessage, { requestId, stepId: `generation-error-${requestId}` });
            await chatHistory.saveToDatabase();
        } catch {
            console.error(`[Orchestrator] [${requestId}] Could not persist generation failure.`);
        }
    }
}

/** Source durability is independent of compilation. Static builds never hold
 * the generation/chat lock; the maintenance worker refreshes them separately. */
async function executeCleanup(requestId: string, sessionId: string, aiProjectId: string, previewWorkStarted: boolean, title?: string): Promise<{ saved: boolean; revision?: string; checkpointId?: string }> {
    try {
        const draft = previewWorkStarted ? await persistProjectDraft(aiProjectId, sessionId, title) : undefined;
        return { saved: true, ...draft };
    } catch {
        sendToSession(sessionId, { type: 'status_update', requestId, status: 'Changes remain in the live preview. Cloud backup will retry in the background.' });
        return { saved: false };
    } finally {
        errorRecovery.clearRecoveryAttempts(requestId);
    }
}
