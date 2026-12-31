import { readConnectorRequest } from "../../src/lib/builder/connectors.js";
// File: server/ai-engine/StreamHandler.ts
import { ChatHistoryManager } from '../chat-history.js';
import { EnhancedLangGraphService } from '../services/EnhancedLangGraphService.js';
import { TokenUsage } from '../models/TokenUsage.mongoose.js';
import { ThreeLayerErrorRecovery } from './ErrorRecovery.js';
import { GENERATION_RECURSION_LIMIT } from '../services/generationFinalization.js';
import { securityRepairActivity } from '../services/app-security/repair-activity.js';
import { FileChangeTracker } from '../services/fileChangeTracker.js';
import { isShopifyTool } from '../../src/lib/builder/shopify.js';
import { connectorTimelineResult, describeRunTool, shopifyTimelineTool, stripeTimelineTool } from '../services/runTimeline.js';
import { agentPermissionForTool } from '../../src/lib/builder/agent-permissions.js';
import { randomUUID } from 'node:crypto';
import { REQUEST_PROJECT_SECRET_TOOL } from '../tools/RequestProjectSecretTool.js';
import { readProjectSecretRequest } from '../../src/lib/builder/secret-request.js';

interface UsageContext {
    userId?: string;
    aiProjectId: string;
    workspaceId?: string;
    userPrompt: string;
    sessionId?: string;
    billingRequestId?: string;
    providerMode?: 'platform' | 'byok';
}

export async function streamWithAdvancedLangGraph(  
  enhancedLangGraphService: EnhancedLangGraphService,  
  chatHistory: ChatHistoryManager,  
  userPrompt: any,  
  systemInstruction: string,  
  sendCallback: (data: any) => void,
  requestId: string,  
  _errorRecovery: ThreeLayerErrorRecovery,
  usageContext?: UsageContext,
  abortSignal?: AbortSignal
): Promise<void> {  
    try {  
        console.log(`[StreamHandler] [${requestId}] 🌊 Stream Initiated at ${new Date().toISOString()}`);

        const formattedHistory = chatHistory.toGeminiFormat();
        // The last message is the current user prompt (already with dynamic system notes!)
        const currentMessageObj = formattedHistory.pop();
        // Attachment prompts already contain the resolved runner paths and describe
        // which files the selected model can see. History only retains metadata.
        const currentUserMessage = Array.isArray(userPrompt) ? userPrompt : currentMessageObj?.content ?? userPrompt;

        const stream = enhancedLangGraphService.streamEnhancedResponse(  
            currentUserMessage,  
            systemInstruction,  
            formattedHistory,  
            // Keep enough bounded graph capacity for normal generation plus
            // thirty focused final repair/build passes.
            { recursionLimit: GENERATION_RECURSION_LIMIT },
            abortSignal
        );  
  
        const fileChanges = new FileChangeTracker();
        const toolLabels = new Map<string, NonNullable<ReturnType<typeof describeRunTool>>>();
        let lastChunkTime = Date.now();

        for await (const chunk of stream) {  
            const now = Date.now();
            const diff = now - lastChunkTime;
            
            // Log if there is a significant gap between chunks (indicates LLM latency)
            if (diff > 15000) {
                console.log(`[StreamHandler] [${requestId}] More than 15000ms for chunk! +${(diff/1000).toFixed(2)}s since last chunk.`);
            }
            lastChunkTime = now;

            if (abortSignal?.aborted) {
                throw new Error('AbortError');
            }

            // A yielded provider error cannot be recovered after this stream
            // closes. Let the orchestrator persist and report the actual cause.
            if (chunk.type === 'error') {
                throw new Error(typeof chunk.content === 'string' ? chunk.content : 'The AI generation stream failed.');
            }
 
            await processStreamChunk(
                chunk, 
                requestId, 
                chatHistory, 
                sendCallback, 
                usageContext,
                fileChanges,
                toolLabels
            );
        }  
    } catch (error: any) {  
        if (error.name === 'AbortError' || abortSignal?.aborted) {
            throw error;
        }
        console.error(`[StreamHandler] [${requestId}] ❌ Error in loop:`, error);
        // The exhausted stream cannot resume here. The orchestrator owns the
        // durable error message and marks the request failed exactly once.
        throw error;
    }  
}

async function processStreamChunk(
    chunk: any,
    requestId: string,
    chatHistory: ChatHistoryManager,
    sendCallback: (data: any) => void,
    usageContext?: UsageContext,
    fileChanges = new FileChangeTracker(),
    toolLabels = new Map<string, NonNullable<ReturnType<typeof describeRunTool>>>()
) {
    try {  
        if (chunk.type === 'agent_response') {  
            const content = typeof chunk.content === 'string' ? chunk.content.trim() :
                Array.isArray(chunk.content) ? chunk.content
                    .filter((part: { type?: string; text?: string }) => part?.type === 'text' && typeof part.text === 'string')
                    .map((part: { text: string }) => part.text).join('\n').trim() : '';
            const clarification = chunk.metadata?.clarification === true;
            const hasTools = Boolean(chunk.tool_calls?.length);
            let progress: { stepId: string; label: string; timestamp: string; timelineLabel?: string; detail?: { kind: 'note'; text: string } } | undefined;
            if (hasTools) {
                const first = chunk.tool_calls[0];
                const label = content ? 'Agent update' : describeRunTool(first.name || '', first.args || {})?.label;
                if (label) {
                    const stepId = `run-progress-${randomUUID()}`;
                    const detail = content ? { kind: 'note' as const, text: content.slice(0, 1200) } : undefined;
                    if (detail) chatHistory.addMessage('status', label, { requestId, stepId, isToolCall: true, timelineDetail: detail });
                    progress = { stepId, label: content.slice(0, 160) || label, timestamp: new Date().toISOString(),
                        ...(detail ? { timelineLabel: label, detail } : {}) };
                }
            }
            if (content && !hasTools) {
                chatHistory.addMessage('assistant', content, { requestId, stepId: `${clarification ? 'build-clarification-' : ''}${randomUUID()}` });
                await chatHistory.saveToDatabase();
                sendCallback({  
                    type: 'stream_chunk',  
                    requestId,
                    data: { type: 'content', content, clarification }
                });  
            }
            
            // ✅ Send UI Edit Updates for File Operations
            if (chunk.tool_calls && chunk.tool_calls.length > 0) {
                fileChanges.track(chunk.tool_calls);
                for (const tc of chunk.tool_calls) {
                    const toolName = tc.name || '';
                    const toolArgs = tc.args || {};
                    const label = describeRunTool(toolName, toolArgs);
                    if (label && typeof tc.id === 'string' && toolLabels.size < 250) toolLabels.set(tc.id, label);
                    let isEdit = false;
                    let editPath = '';
                    let editAction = '';

                    const normalizedName = toolName.toLowerCase();
                    if (normalizedName.includes('create_file') || normalizedName.includes('createfile') || normalizedName.includes('write_file')) {
                        isEdit = true;
                        editPath = toolArgs.filePath || toolArgs.file_path || toolArgs.path || 'unknown';
                        editAction = 'write';
                    } else if (normalizedName.includes('replace_in_file') || normalizedName.includes('replaceinfile')) {
                        isEdit = true;
                        editPath = toolArgs.filePath || toolArgs.file_path || toolArgs.path || 'unknown';
                        editAction = 'edit';
                    } else if (normalizedName.includes('append_to_file') || normalizedName.includes('appendtofile')) {
                        isEdit = true;
                        editPath = toolArgs.filePath || toolArgs.file_path || toolArgs.path || 'unknown';
                        editAction = 'edit';
                    }

                    if (isEdit && editPath !== 'unknown') {
                        chatHistory.addEdit(requestId, editPath, editAction);
                        sendCallback({
                            type: 'ui_edit_update',
                            requestId,
                            edit: { path: editPath, action: editAction }
                        });
                    }
                }
                await chatHistory.saveToDatabase();
                if (progress) sendCallback({ type: 'run_activity', requestId, progress: true, ...progress });
            }

        } else if (chunk.type === 'tool_response') {  
            const changedPath = fileChanges.complete(chunk.tool_call_id);
            if (changedPath) sendCallback({ type: 'project_file_changed', requestId, path: changedPath });
            const toolNameForDisplay = chunk.tool_name || chunk.tool_call_id;
            if (toolNameForDisplay === REQUEST_PROJECT_SECRET_TOOL) {
                let content: { secretRequest?: unknown } | undefined;
                try { content = JSON.parse(chunk.content); } catch { /* Tool errors have no form. */ }
                const secretRequest = readProjectSecretRequest(content?.secretRequest);
                if (secretRequest) {
                    const stepId = `project-secret-request-${requestId}-${chunk.tool_call_id}`;
                    chatHistory.addMessage('status', JSON.stringify(secretRequest), { stepId, requestId });
                    await chatHistory.saveToDatabase();
                    sendCallback({ type: 'project_secret_request', requestId, stepId, secretRequest, timestamp: new Date().toISOString() });
                }
                return;
            }
            if (toolNameForDisplay === 'call_gateway_connection' || toolNameForDisplay === 'resume_approved_action' || toolNameForDisplay === 'setup_stripe_checkout' || isShopifyTool(toolNameForDisplay) || agentPermissionForTool(toolNameForDisplay)) {
                let output: any;
                try { output = JSON.parse(chunk.content); } catch { /* No structured request. */ }
                const connectorRequest = readConnectorRequest(output?.connectorRequest);
                if (connectorRequest) {
                    const stepId = 'connector-request-' + requestId + '-' + connectorRequest.id;
                    chatHistory.addMessage('status', JSON.stringify(connectorRequest), { stepId, requestId });
                    await chatHistory.saveToDatabase();
                    sendCallback({ type: 'connector_request', requestId, stepId, connectorRequest, timestamp: new Date().toISOString() });
                }
            }
            const securityLabel = securityRepairActivity(toolNameForDisplay, chunk.content);
            if (securityLabel) {
                const stepId = `security-tool-${requestId}-${chunk.tool_call_id}`;
                chatHistory.addMessage('status', securityLabel, { stepId, requestId, status: 'completed' });
                await chatHistory.saveToDatabase();
                sendCallback({ type: 'security_tool_step', requestId, stepId, label: securityLabel, timestamp: new Date().toISOString() });
                toolLabels.delete(chunk.tool_call_id);
                return;
            }
            // console.log(`[StreamHandler] [${requestId}] Tool Result: ${toolNameForDisplay}`);
            
            const activity = toolLabels.get(chunk.tool_call_id) || describeRunTool(toolNameForDisplay);
            toolLabels.delete(chunk.tool_call_id);
            if (!activity) return;
            let failed = typeof chunk.content === 'string' && chunk.content.startsWith('Tool execution failed:');
            let detail = activity.detail;
            let label = activity.label;
            try {
                const result = JSON.parse(chunk.content);
                if (toolNameForDisplay === 'stripe_get_account_info' && result?.reused === true) return;
                failed ||= result?.success === false && result?.status !== 'awaiting_user';
                detail = connectorTimelineResult(toolNameForDisplay, result, detail) ?? detail;
                const shopifyTool = shopifyTimelineTool(toolNameForDisplay, result);
                if (shopifyTool && detail?.kind === 'shopify') {
                    label = detail.state === 'pending' ? 'Waiting for approval' : describeRunTool(shopifyTool)?.label ?? label;
                    const outcome = toolNameForDisplay === 'resume_approved_action' ? result.result : result;
                    if (shopifyTool === 'shopify_connection_status' && outcome?.newStore === true && detail.state === 'succeeded')
                        label = 'Created Shopify store';
                    failed ||= detail.state === 'failed';
                    if (failed) label = shopifyTool === 'shopify_add_product_images' ? 'Shopify image update failed' : 'Shopify action failed';
                }
                const stripeTool = stripeTimelineTool(toolNameForDisplay, result);
                if (stripeTool && detail?.kind === 'stripe') {
                    label = describeRunTool(stripeTool)?.label ?? label;
                    failed ||= detail.state === 'failed';
                    if (detail.state !== 'succeeded') {
                        label = label.replace(/^Created /, 'Create ').replace(/^Updated /, 'Edit ')
                          .replace(/^Checked /, 'Check ').replace(/^Recommended /, 'Recommend ').replace(/^Prepared /, 'Prepare ')
                          .replace(/^Read Stripe products/, 'List Stripe products');
                    }
                }
            } catch {
                if (failed && toolNameForDisplay === 'shopify_add_product_images') {
                    label = 'Shopify image update failed';
                    const denied = /This action is set to Never allow in connector permissions\.$/.test(chunk.content);
                    const invalidInput = /^(?:Tool execution failed: )(?:Tool 'shopify_add_product_images' execution failed: )?(?:\[\s*\{\s*"|Received tool input did not match expected schema)/.test(chunk.content);
                    const error = denied ? 'Update product is set to Never allow. Change it in the Shopify connector settings to retry.'
                        : invalidInput ? 'The image request has invalid fields. Check the product ID and image source, then retry.'
                        : 'The image update did not return a Shopify result. Check the product and image source, then retry.';
                    detail = connectorTimelineResult(toolNameForDisplay, { success: false, error }, detail);
                }
            }
            const status = failed ? 'failed' : 'completed';
            const stepId = `run-tool-${randomUUID()}`;
            const timestamp = new Date().toISOString();
            chatHistory.addMessage('status', label, { isToolCall: true, requestId, stepId, status, timelineDetail: detail });
            await chatHistory.saveToDatabase();
            sendCallback({ type: 'run_activity', requestId, stepId, timestamp, label, status, detail });

        } else if (chunk.type === 'usage_report') {
            console.log(`[StreamHandler] [${requestId}] 📊 Received usage_report chunk. Calling handleUsageReport...`);
            await handleUsageReport(chunk, usageContext?.sessionId || requestId, usageContext);
        }  
    } catch (chunkError) {  
        console.error(`[StreamHandler] [${requestId}] Chunk processing EXCEPTION:`, chunkError);  
        throw chunkError;
    }  
}

async function handleUsageReport(chunk: any, sessionId: string, context?: UsageContext) {
    console.log(`[StreamHandler] [${sessionId}] 💰 handleUsageReport called. userId=${context?.userId}, aiProjectId=${context?.aiProjectId}`);
    if (context?.userId) {
        try {
            await TokenUsage.create({
                userId: context.userId,
                projectId: context.aiProjectId,
                sessionId: sessionId,
                modelName: chunk.data.modelName,
                promptSnippet: context.userPrompt.substring(0, 100),
                inputTokens: chunk.data.input_tokens,
                outputTokens: chunk.data.output_tokens,
                totalTokens: chunk.data.total_tokens,
                cachedTokens: chunk.data.cached_tokens || 0,
                over200kTokens: chunk.data.over_200k || 0,
                cacheReadOver200k: chunk.data.cache_read_over_200k || 0,
                workspaceId: context.workspaceId,
                memberId: context.userId,
                requestId: context.billingRequestId,
                providerMode: context.providerMode ?? 'platform',
                platformCreditsUsed: 0,
                builderRuntimeUsed: chunk.data.builder_runtime_used ?? 0
            });
        } catch (dbError) {
            console.error('[TokenUsage] Failed to save usage stats:', dbError);
        }
    }
}
