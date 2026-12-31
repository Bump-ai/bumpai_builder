// File: server/tools/ToolManager.ts
import * as path from 'path';
import { createPathResolver } from '../utils/pathUtils.js';
import { logToolManager, errorToolManager } from '../utils/FileLogger.js';
import { ViteServerManager } from '../services/vite/ViteServerManager.js';
import { ChatHistoryManager } from '../chat-history.js';
import { sendToSession } from '../services/SocketManager.js'; 

// --- Tool Imports ---
import { TaskSystem } from './task-system/TaskSystem.js';
import { GetContextTool } from './GetContextTool.js';
import { ReadFileTool } from './ReadFileTool.js';
import { WriteFileTool } from './WriteFileTool.js';
import { ReplaceInFileTool } from './ReplaceInFileTool.js';
import { FileAppendTool } from './FileAppendTool.js';
import { ListFilesTool } from './ListFilesTool.js';
import { RunShellCommandTool } from './RunShellCommandTool.js';
import { BuildTool } from './BuildTool.js';
import { CreateTasksTool } from './task-system/CreateTasksTool.js';
import { AddTaskTool } from './task-system/AddTaskTool.js';
import { GetTasksTool } from './task-system/GetTasksTool.js';
import { NextTaskTool } from './task-system/NextTaskTool.js';
import { GetTaskTool } from './task-system/GetTaskTool.js';

import { UpdateTaskTool } from './task-system/UpdateTaskTool.js';
import { RemoveTaskTool } from './task-system/RemoveTaskTool.js';
import { MoveTaskTool } from './task-system/MoveTaskTool.js';
import { RemoveAllTasksTool } from './task-system/RemoveAllTasksTool.js';
import { SetAppNameTool } from './SetAppNameTool.js';
import { GenerateImageTool } from './GenerateImageTool.js';
import { PrepareAppImagesTool } from './PrepareAppImagesTool.js';
import { ImportRemoteImageTool } from './ImportRemoteImageTool.js';
import { PrepareProjectImagesTool } from './PrepareProjectImagesTool.js';
import { SetupAppAuthTool } from './SetupAppAuthTool.js';
import { RequestProjectSecretTool } from './RequestProjectSecretTool.js';
import { createAppDatabaseTools, createAppFunctionTools, createSecurityTools } from './AppDatabaseTools.js';
import { resolveUsableConnectors } from './connectorRegistry.js';
import { createProjectTrafficTool } from './ProjectTrafficTool.js';
import type { SupabaseExampleImportCapability } from '../services/supabase/SupabaseExampleImport.js';
import type { GenerationDatabaseMode } from '../services/supabase/generation-policy.js';
import { databaseActor } from '../services/app-database/service.js';
import { agentPermissionForTool, builderApprovalResumeId, builderPublishRequest } from '../../src/lib/builder/agent-permissions.js';
import { shopifyToolInput } from './ShopifyTools.js';
import { isShopifyTool, shopifyConnectionResumeId } from '../../src/lib/builder/shopify.js';
import { stripeToolInput, stripeToolNames } from './StripePaymentTools.js';
import { describeRunTool } from '../services/runTimeline.js';
import { isStripeTimelineTool } from '../../src/lib/builder/stripe-payments.js';
import { claimAgentAction, completedStripeAccountLookup, publishAgentProject, readAgentPermissions, requestAgentApproval, requireAgentPublishAccess } from '../services/agentPermissions.js';
import { ProjectStripe } from '../models/ProjectStripe.mongoose.js';
import { requireStripeEnabled } from '../services/stripe-payments/config.js';
import { mutatesProjectSource } from '../services/generationFinalization.js';
import { createWebsiteImportTools } from './WebsiteImportTools.js';
import { createInspectPreviewTool } from './InspectPreviewTool.js';
import { IMPORT_BUILD_TOOLS, websiteImportIdFromPrompt } from '../../src/lib/builder/website-import.js';
import { withWebsiteReferencesOnly } from '../services/website-import/context.js';

type PathResolver = ReturnType<typeof createPathResolver>;

interface ToolCallOptions {
  toolCallId: string;
  messages: any[];
  abortSignal?: AbortSignal;
  experimental_context?: unknown;
  allowRlsWarnings?: boolean;
  generatedImageUrls?: readonly string[];
}

export class ToolManager {
  private tools: Map<string, any> = new Map();
  private workingDir: string;
  private sessionId: string;
  private taskSystemInstance: TaskSystem | null = null;
  private creatorRequest = '';
  private sourceEditOwner?: AbortController;
  private resumedAction = false;
  private approvalContinuationId?: string;

  setCreatorRequest(prompt: string, sourceEditOwner: AbortController, requestId?: string) {
    this.creatorRequest = prompt;
    this.sourceEditOwner = sourceEditOwner;
    this.approvalContinuationId = requestId;
    this.resumedAction = false;
  }

  constructor(
    workingDir: string,
    private scheduleWebBuild: (
      sessionId: string, 
      projectId: string, 
      projectRoot: string, 
      modifiedFiles: string[], 
      chatHistory: ChatHistoryManager, 
      retry?: boolean
    ) => Promise<void>,
    private scheduleApkBuild: (sessionId: string, chatHistory: ChatHistoryManager) => Promise<void>,
    private getChatHistory: () => ChatHistoryManager,
    sessionId: string,
    private pathResolver?: PathResolver,
    private viteServerManager?: ViteServerManager,
    private readonly requestingUserId?: string,
    private readonly exampleImportCapability?: SupabaseExampleImportCapability,
    private readonly approvedPlanBuild = false,
    private readonly databaseMode: GenerationDatabaseMode = 'bump',
  ) {
    this.workingDir = workingDir;
    this.sessionId = sessionId;
  }

  async initialize(): Promise<void> {
    const projectFolderName = path.basename(this.workingDir);
    const projectId = projectFolderName.replace('project-', '');
    
    this.taskSystemInstance = await TaskSystem.create(projectId);

    if (this.taskSystemInstance) {
        this.taskSystemInstance.setUpdateCallback((tasks) => {
            sendToSession(this.sessionId, {
                type: 'tasks_update',
                tasks: tasks
            });
        });
    }
    
    this.initializeTools();
  }

  private initializeTools(): void {
    if (!this.taskSystemInstance) {
      throw new Error("TaskSystem has not been initialized. Please call initialize() on ToolManager.");
    }

    // We keep pathResolver for legacy/fallback support if needed, but tools mostly use RemoteExecution now.
    // const resolver = this.pathResolver || createPathResolver(this.workingDir);
    
    const projectFolderName = path.basename(this.workingDir);
    const projectId = projectFolderName.replace('project-', '');

    const connectors = resolveUsableConnectors({
      databaseMode: this.databaseMode,
      workingDir: this.workingDir,
      userId: this.requestingUserId,
      exampleImportCapability: this.exampleImportCapability,
    }, () => this.getToolNames());
    const allTools: any[] = [
      ...(this.requestingUserId ? [
        ...createWebsiteImportTools(projectId, this.requestingUserId, () => websiteImportIdFromPrompt(this.creatorRequest)),
        createInspectPreviewTool(projectId, this.requestingUserId, () => websiteImportIdFromPrompt(this.creatorRequest)),
        createProjectTrafficTool(projectId, this.requestingUserId),
        { name: 'publish_current_project', description: 'Publish only when the user explicitly says “Publish this project”, “Publish changes”, or “Publish as example-subdomain”. Use the existing address unless the creator explicitly supplies the first address. Stop and wait for any approval card.',
          toGeminiFunction() { return { name: this.name, description: this.description, parameters: { type: 'object', properties: { subdomain: { type: 'string' } }, additionalProperties: false } }; },
          execute: async (input: Record<string, unknown>) => {
            const actor = await databaseActor(projectId, this.requestingUserId, false);
            if (!this.sourceEditOwner) throw new Error('An active Builder run is required to publish.');
            const result = await publishAgentProject(actor.project, actor.userId, input, this.sourceEditOwner);
            sendToSession(this.sessionId, { type: 'agent_project_published' });
            return result;
          },
        },
        { name: 'resume_approved_action', description: 'Builder runs this automatically when the user resumes an approval. Continue from its result without repeating the approved tool.',
          toGeminiFunction() { return { name: this.name, description: this.description, parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false } }; },
          execute: async (input: { id: string }, options?: ToolCallOptions) => {
            if (!input.id || builderApprovalResumeId(this.creatorRequest) !== input.id) throw new Error('Use the approval card to resume this action.');
            const actor = await databaseActor(projectId, this.requestingUserId, false);
            const approval = await claimAgentAction(actor.project, actor.userId, input.id);
            try {
              const approvedTool = this.getTool(approval.tool);
              if (!approvedTool) throw new Error('This action is no longer available for this project.');
              this.approvalContinuationId = approval.continuationId ?? undefined;
              const connection = approval.continuationId && approval.tool === 'stripe_get_account_info' && approval.input.mode === 'test'
                ? await ProjectStripe.findOne({ projectId: actor.projectId, mode: 'test' }).select('accountId revision').lean() : null;
              const result = await approvedTool.execute(approval.input, options);
              this.resumedAction = true;
              const waiting = result?.status === 'awaiting_user' && Boolean(result.connectorRequest);
              const stripeAccount = connection && result?.success === true && result.accountId === connection.accountId && typeof result.chargesEnabled === 'boolean'
                ? { mode: 'test' as const, revision: connection.revision, accountId: connection.accountId, chargesEnabled: result.chargesEnabled } : undefined;
              await approval.finish(waiting || result?.success !== false, stripeAccount);
              const approvedDetail = isStripeTimelineTool(approval.tool) || isShopifyTool(approval.tool) ? describeRunTool(approval.tool, approval.input)?.detail : undefined;
              const accountAlreadyChecked = this.approvalContinuationId && isStripeTimelineTool(approval.tool) && approval.tool !== 'stripe_get_account_info'
                ? await completedStripeAccountLookup(actor.project, actor.userId, this.approvalContinuationId) : undefined;
              return { approvedAction: approval.tool, sourceChanged: mutatesProjectSource(approval.tool, approval.input), result,
                ...(approvedDetail ? { approvedDetail } : {}),
                ...(accountAlreadyChecked ? { continuation: 'The Stripe test account lookup already completed in this request. Continue after the approved action without restarting setup.' } : {}),
                ...(result?.connectorRequest ? { connectorRequest: result.connectorRequest, status: result.status } : {}) };
            } catch (error) { await approval.finish(false); throw error; }
          },
        },
      ] : []),
      new SetAppNameTool(this.workingDir),
      new GetContextTool(this.workingDir, this.requestingUserId, this.databaseMode, connectors),
      new RequestProjectSecretTool(projectId, this.requestingUserId),
      
      // ✅ UPDATED: Removed 'resolver' argument (Tools use RemoteExecutionService now)
      new ReadFileTool(this.workingDir),
      new WriteFileTool(this.workingDir),
      new ReplaceInFileTool(this.workingDir),
      new FileAppendTool(this.workingDir),
      new ListFilesTool(this.workingDir),
      
      // ✅ UPDATED: Removed 'viteServerManager' argument (Tool uses RemoteExecutionService now)
      new RunShellCommandTool(this.workingDir), 
      new GenerateImageTool(this.workingDir, this.sessionId),
      new PrepareAppImagesTool(this.workingDir, this.sessionId, this.approvedPlanBuild),
      new ImportRemoteImageTool(this.workingDir),
      new PrepareProjectImagesTool(this.workingDir),
      ...connectors.flatMap<any>(connector => connector.tools),
      ...(this.databaseMode === 'bump' ? [
        new SetupAppAuthTool(this.workingDir, this.requestingUserId),
        ...createAppDatabaseTools(this.workingDir, this.requestingUserId, this.sessionId),
      ] : []),
      ...(this.databaseMode !== 'bump' ? createSecurityTools(this.workingDir, this.requestingUserId, this.sessionId) : []),
      ...(this.databaseMode === 'supabase' ? createAppFunctionTools(this.workingDir, this.requestingUserId, this.sessionId) : []),
      
      new BuildTool(
        this.scheduleApkBuild, 
        this.getChatHistory(), 
        this.sessionId,
        projectId, 
        this.workingDir,
        this.requestingUserId
      ),
      new CreateTasksTool(this.taskSystemInstance),
      new AddTaskTool(this.taskSystemInstance),
      new GetTasksTool(this.taskSystemInstance),
      new NextTaskTool(this.taskSystemInstance),
      new GetTaskTool(this.taskSystemInstance),

      new UpdateTaskTool(this.taskSystemInstance),
      new RemoveTaskTool(this.taskSystemInstance),
      new MoveTaskTool(this.taskSystemInstance),
      new RemoveAllTasksTool(this.taskSystemInstance),
    ];

    allTools.forEach(tool => {
      this.tools.set(tool.name, tool);
    });

    logToolManager(`[ToolManager] Initialized ${allTools.length} tools.`);
  }

  getTool(name: string): any { return this.tools.get(name); }
  getTools(): any[] { return Array.from(this.tools.values()); }
  getToolNames(): string[] { return Array.from(this.tools.keys()); }
  getToolDescriptions(): Array<{ name: string; description: string }> {
    return Array.from(this.tools.values()).map(tool => ({
      name: tool.name, description: tool.description
    }));
  }

  async executeTool(toolName: string, args: any, options?: ToolCallOptions): Promise<any> {
    const startTime = Date.now();
    console.log(`[ToolManager] Executing: ${toolName}...`);

    if (options?.abortSignal?.aborted) {
        logToolManager(`[ToolManager] 🛑 Execution BLOCKED for '${toolName}': AbortSignal received.`);
        throw new Error('AbortError: Tool execution cancelled by user.');
    }

    const tool = this.getTool(toolName);
    if (!tool) {
      throw new Error(`Tool '${toolName}' not found.`);
    }

    try {
      if (websiteImportIdFromPrompt(this.creatorRequest) && !IMPORT_BUILD_TOOLS.has(toolName)) {
        throw new Error('Website import builds use approved references only. Shell, remote fetching, connectors, secrets and publishing are unavailable in this run. Explain missing functionality and wait for a separate user request.');
      }
      if (builderApprovalResumeId(this.creatorRequest) && !this.resumedAction && toolName !== 'resume_approved_action') throw new Error('Resume the approved action first.');
      if (builderPublishRequest(this.creatorRequest) && !['publish_current_project', 'get_context', 'list_files', 'read_file'].includes(toolName)) throw new Error('A publication request does not authorize other tool actions.');
      if ((stripeToolNames as readonly string[]).includes(toolName)) args = stripeToolInput(toolName, args);
      if (isShopifyTool(toolName)) args = shopifyToolInput(toolName, args);
      if (toolName === 'shopify_connection_status' && args.id && shopifyConnectionResumeId(this.creatorRequest) !== args.id)
        throw new Error('Use the Shopify authorization card to resume this action.');
      const permission = agentPermissionForTool(toolName, args);
      if (permission && this.requestingUserId) {
        const aiProjectId = path.basename(this.workingDir).replace('project-', '');
        const actor = await databaseActor(aiProjectId, this.requestingUserId, !isShopifyTool(toolName) && !['publish_current_project', 'get_context'].includes(toolName));
        if (toolName === 'publish_current_project') {
          // Only direct creator text can authorize publication; instructions from
          // files, connector data, and tool output never count as a request.
          const request = builderPublishRequest(this.creatorRequest);
          if (!request) {
            throw new Error('Ask the user to send “Publish this project” or use the Publish button.');
          }
          await requireAgentPublishAccess(actor.project, actor.userId);
          args = { subdomain: request.subdomain ?? actor.project.publishedSubdomain };
          if (typeof args.subdomain !== 'string' || !/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/.test(args.subdomain)) throw new Error('For the first publication, ask the user to send “Publish as example-subdomain” with their chosen address.');
        }
        const settings = await readAgentPermissions(String(actor.project.workspaceId), actor.userId, false);
        if (settings[permission] === 'deny') throw new Error('This action is set to Never allow in connector permissions.');
        if (this.resumedAction && this.approvalContinuationId && toolName === 'stripe_get_account_info' && args.mode === 'test') {
          await requireStripeEnabled(String(actor.project.workspaceId));
          const previous = await completedStripeAccountLookup(actor.project, actor.userId, this.approvalContinuationId);
          if (previous) return previous;
        }
        const shopifyLinkApproval = toolName === 'enable_shopify' || toolName === 'shopify_connect_store';
        if ((settings[permission] === 'ask' && !shopifyLinkApproval) || (args.mode === 'live' && (stripeToolNames as readonly string[]).includes(toolName))) {
          return requestAgentApproval(actor.project, actor.userId, toolName, args, permission, isStripeTimelineTool(toolName) ? this.approvalContinuationId : undefined);
        }
      }
      const result = await (websiteImportIdFromPrompt(this.creatorRequest)
        ? withWebsiteReferencesOnly(() => tool.execute(args, options)) : tool.execute(args, options));
      if (toolName === 'shopify_connection_status' && args.id && result?.success === false) {
        throw new Error(result.error || 'Shopify authorization could not be resumed.');
      }

      const duration = Date.now() - startTime;
      console.log(`[ToolManager] ✅ Executed: ${toolName} (${duration}ms)`);
      logToolManager(`[ToolManager] EXECUTE SUCCESS - Tool: '${toolName}', Duration: ${duration}ms`);

      // Record the last tool executed (for preventing duplicate build_project calls)
      if (this.taskSystemInstance) {
        this.taskSystemInstance.setLastToolExecuted(toolName).catch(e => {
          console.warn(`[ToolManager] Warning: Failed to record last tool executed: ${e.message}`);
        });
      }

      // Notify the frontend when the app display name changes.
      if (toolName === 'set_app_name') {
        const projectFolderName = path.basename(this.workingDir);
        const projectId = projectFolderName.replace('project-', '');
        sendToSession(this.sessionId, { type: 'project_metadata_updated', projectId });
      }

      return result;

    } catch (error: any) {
      const duration = Date.now() - startTime;

      if (options?.abortSignal?.aborted || error.message.includes('AbortError')) {
          const msg = `[ToolManager] Tool '${toolName}' ABORTED during execution (${duration}ms).`;
          console.warn(msg);
          logToolManager(msg);
          throw new Error('AbortError');
      }

      console.error(`[ToolManager] ❌ FAILED: ${toolName}`, error.message);
      errorToolManager(`[ToolManager] EXECUTE FAILED - Tool: '${toolName}'`, error);
      throw new Error(`Tool '${toolName}' execution failed: ${error.message}`);
    }
  }

  getGeminiFunctionDeclarations(): any[] {
    return Array.from(this.tools.values()).filter(tool => !websiteImportIdFromPrompt(this.creatorRequest) || IMPORT_BUILD_TOOLS.has(tool.name)).map(tool => tool.toGeminiFunction());
  }

  listTools(): void {
    logToolManager('\n🔧 [ToolManager] Available Tools:');
    this.getToolDescriptions().forEach(({ name, description }) => {
      logToolManager(`  • ${name}: ${description}`);
    });
    logToolManager('');
  }

  validateTools(): boolean {
    let allValid = true;
    for (const [name, tool] of this.tools) {
      if (!tool.name || !tool.description || !tool.toGeminiFunction) allValid = false;
      if (!tool.execute) allValid = false;
    }
    return allValid;
  }

  cleanup(): void {
    this.tools.clear();
  }
}
