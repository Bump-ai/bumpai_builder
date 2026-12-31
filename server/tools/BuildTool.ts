// File: server/tools/BuildTool.ts
import { logBuildTool, errorBuildTool } from '../utils/FileLogger.js';
import { ChatHistoryManager } from '../chat-history.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { appBrandColor } from '../services/AppBrand.js';
import { viteServerManager } from '../services/vite/ViteServerManager.js';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import { ScreenshotService } from '../services/ScreenshotService.js';
import { sendToSession } from '../services/SocketManager.js';
import { advancedRequestManager } from '../ai-engine/index.js';
import {
  ensureCanonicalPreviewBridge,
  ensureCanonicalRouteManifest,
  findMissingNavigationRoutes,
  findPreviewRouteContractIssues,
  type RouteSourceFile,
} from '../validation/routeConsistency.js';
import { analyzeDesignQuality } from '../validation/designQuality.js';
import { finalizeSupabaseBuild, prepareSupabaseBuild } from '../services/supabase/SupabaseBuildContract.js';
import { finalizeSupabaseDataBuild, prepareSupabaseDataBuild } from '../services/supabase/SupabaseDataBuildContract.js';
import { sanitizeGenerationDiagnostic } from '../ai-engine/generationFailure.js';
import { ProjectImageService, imagePreparationFailureMessage } from '../services/ProjectImageService.js';
import { hasBuiltProjectPreview } from '../services/checkpoints/starter.js';
import { prepareAppBackendBuild, verifyBackendManifest, BACKEND_MANIFEST } from '../services/app-database/source.js';
import { AppAuthUiIntent, AppDatabaseBinding } from '../models/AppDatabase.mongoose.js';

interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
  allowRlsWarnings?:boolean;
  generatedImageUrls?: readonly string[];
}

export class BuildTool {
  name = 'build_project';
  description = 'Compile the latest app changes and check the live preview without restarting it. Initial builds and changed dependencies or build configuration also run full runtime and navigation checks. Static previews refresh separately. Publishing requires an explicit user action.';
  
  constructor(
    private scheduleApkBuild: any,
    private chatHistoryManager: ChatHistoryManager,
    private sessionId: string,
    private projectId: string,
    private projectRoot: string,
    private readonly requestingUserId?: string
  ) {}

  toGeminiFunction() {
    return {
      name: this.name,
      description: this.description,
      parameters: {
        type: 'object',
        properties: {
          buildType: {
            type: 'string',
            enum: ['web', 'apk'],
            default: 'web'
          }
        }
      }
    };
  }

  private async broadcastStep(stepId: string, status: 'in-progress' | 'completed' | 'failed', text: string) {
    const requestId = advancedRequestManager.getActiveRequests().find(r => r.sessionId === this.sessionId)?.id;
    const step = {
      role: 'build',
      status,
      stepId,
      requestId,
      parts: [{ text }]
    };
    
    this.chatHistoryManager.addMessage('build', text, { stepId, status, requestId });
    await this.chatHistoryManager.saveToDatabase();
    sendToSession(this.sessionId, { type: 'build_step', requestId, step });
  }

  async execute(params: { buildType?: 'web' | 'apk' }, options?: ToolCallOptions): Promise<string> {
    const { buildType = 'web' } = params;
    logBuildTool(`[BuildTool] EXECUTE START - Project: ${this.projectId}, Type: ${buildType}`);

    if (buildType === 'apk') {
        await this.scheduleApkBuild(this.sessionId, this.chatHistoryManager);
        return '🚀 APK build scheduled.';
    }

    const activeReq = advancedRequestManager.getActiveRequests().find(r => r.sessionId === this.sessionId);
    const updateBuildOutcome = (succeeded: boolean, failure?: string) => {
      if (!activeReq) return;
      activeReq.metadata.buildDetected = true;
      activeReq.metadata.buildSucceeded = succeeded;
      activeReq.metadata.lastBuildFailure = succeeded ? undefined : failure || activeReq.metadata.lastBuildFailure;
      advancedRequestManager.updateRequestStatus(activeReq.id, activeReq.status, {
        buildDetected: true,
        buildSucceeded: succeeded,
        lastBuildFailure: activeReq.metadata.lastBuildFailure,
      });
    };
    updateBuildOutcome(false);

    try {
      const stepId = `build-${Date.now()}`;
      const checkImages = async () => {
        await this.broadcastStep(stepId, 'in-progress', 'Checking and saving app images...');
        const images = await new ProjectImageService(RemoteExecutionService).prepare(this.projectId, {
          signal: options?.abortSignal, generatedImageUrls: options?.generatedImageUrls,
        });
        if (!images.success) throw new Error(imagePreparationFailureMessage(images));
      };

      const existing = await ProjectMetadata.findOne({ aiProjectId: this.projectId })
        .select('hasSuccessfulBuild draftBuildError draftBuildErrorRevision publishedUrl checkpoints lastCheckpointId internalPreviewRevision draftCheckpointRevision').lean();
      if (existing && hasBuiltProjectPreview(existing)) {
        // Older runners can finish their existing lease during a rolling
        // release. They retain the strict path until the new agent is present.
        let live;
        try { live = await RemoteExecutionService.checkLiveProject(this.projectId, options?.abortSignal); }
        catch (error) { if (options?.abortSignal?.aborted) throw error; live = null; }
        const needsFailedStaticVerification = existing.draftBuildError && existing.draftBuildErrorRevision === live?.revision;
        if (live && !live.fullBuildRequired && !live.unavailable && !needsFailedStaticVerification) {
          if (!live.success) throw new Error(`Live preview check failed:\n${live.errors.join('\n')}`);
          if (options?.generatedImageUrls?.length) await checkImages();
          await this.broadcastStep(stepId, 'in-progress', 'Compiling the preview…');
          const buildResult = await RemoteExecutionService.verifyBuild(this.projectId, options?.abortSignal, { repairImports: false });
          if (!buildResult.success) throw new Error(`Compile Failed. Logs:\n${buildResult.output}`);
          await this.broadcastStep(stepId, 'completed', 'Preview build passed. Changes appear through hot reload.');
          updateBuildOutcome(true);
          return 'The preview compiled and passed live Vite transform/import checks. The running preview updates through hot reload. Static preview upload runs separately. No public release was made.';
        }
      }

      await checkImages();

      let sourceFiles = await this.readRouteSourceFiles();
      const bridgeRepair = ensureCanonicalPreviewBridge(sourceFiles);
      if (bridgeRepair.repaired && bridgeRepair.path && bridgeRepair.content) {
        logBuildTool(`[BuildTool] Restoring canonical preview bridge: ${bridgeRepair.path}`);
        await RemoteExecutionService.writeFile(this.projectId, bridgeRepair.path, bridgeRepair.content);
        sourceFiles = bridgeRepair.files;
      }
      const routeManifestRepair = ensureCanonicalRouteManifest(sourceFiles);
      if (routeManifestRepair.repaired && routeManifestRepair.path && routeManifestRepair.content) {
        logBuildTool(`[BuildTool] Synchronizing route manifest: ${routeManifestRepair.path}`);
        await RemoteExecutionService.writeFile(
          this.projectId,
          routeManifestRepair.path,
          routeManifestRepair.content,
        );
        sourceFiles = routeManifestRepair.files;
      }

      // --- PHASE 1: COMPILE CHECK ---
      await this.broadcastStep(stepId, 'in-progress', 'Phase 1: Compiling code...');
      const supabaseProof = await prepareSupabaseBuild(this.projectId, RemoteExecutionService);
      const supabaseDataProof = await prepareSupabaseDataBuild(this.projectId, this.requestingUserId, RemoteExecutionService);
      const backendProject = await ProjectMetadata.findOne({ aiProjectId: this.projectId }).select('_id');
      if (!backendProject) throw new Error('Project identity is unavailable for backend verification.');
      const backendProof = await prepareAppBackendBuild(this.projectId, RemoteExecutionService, String(backendProject._id),{allowRlsWarnings:options?.allowRlsWarnings===true});
      // Full SQL fixtures and authored UI journeys run only in an explicit scan.
      // Never consume core build attempts parsing optional test contracts.
      const authUiIntent = await AppAuthUiIntent.findOne({ projectId: String(backendProject._id), status: 'dispatched' }).select('id').lean();
      const buildResult = await RemoteExecutionService.verifyBuild(this.projectId, options?.abortSignal);

      if (!buildResult.success) {
        throw new Error(`Compile Failed. Logs:\n${buildResult.output}`);
      }
      await finalizeSupabaseBuild(this.projectId, supabaseProof, RemoteExecutionService);
      await finalizeSupabaseDataBuild(this.projectId, this.requestingUserId, supabaseDataProof, RemoteExecutionService);
      if (backendProof) await verifyBackendManifest(backendProof, String(backendProject._id),{allowRlsWarnings:options?.allowRlsWarnings===true});
      await RemoteExecutionService.writeFile(this.projectId, `dist/${BACKEND_MANIFEST}`, JSON.stringify(backendProof) + '\n');
      const invitationWarning = supabaseProof && supabaseProof.capabilities?.invite !== 1
        ? '\n\nAuthentication warning: this build cannot enable invitations from Bump because its Supabase client differs from the maintained invitation runtime. ' +
          'Do not claim legacy invitations are ready. New app accounts use setup_app_auth and Users. Preserve the existing Supabase data integration until its separate migration; ' +
          'do not treat native Bump app sessions as Supabase tokens. ' +
          'For an unrelated app edit, preserve the customized integration and explain that invitations still need an authentication update.'
        : '';

      // --- PHASE 2: NAVIGATION CONTRACT ---
      await this.broadcastStep(stepId, 'in-progress', 'Phase 2: Verifying application routes...');
      const missingRoutes = findMissingNavigationRoutes(sourceFiles);
      const routeContractIssues = findPreviewRouteContractIssues(sourceFiles);
      if (missingRoutes.length > 0 || routeContractIssues.length > 0) {
        const details = [
          ...missingRoutes.map(({ route, files }) =>
            `- ${route} is linked from ${files.join(', ')} but has no matching <Route>.`,
          ),
          ...routeContractIssues.map((issue) => `- ${issue}`),
        ].join('\n');
        throw new Error(
          `Navigation Check Failed:\n${details}\n\n` +
          'Create real pages for internal navigation, keep APP_ROUTES synchronized with <Route>, and preserve ' +
          'the template BuilderPreviewBridge. A wildcard 404 route does not count as a valid destination.',
        );
      }

      // --- PHASE 3: SOURCE-LEVEL VISUAL COMPOSITION REVIEW ---
      await this.broadcastStep(stepId, 'in-progress', 'Phase 3: Reviewing visual composition...');
      const designReport = analyzeDesignQuality(sourceFiles);
      if (designReport.warnings.length > 0) {
        logBuildTool(`[BuildTool] Visual composition warnings:\n- ${designReport.warnings.join('\n- ')}`);
      }

      // --- PHASE 4: RUNTIME DIAGNOSTICS ---
      await this.broadcastStep(stepId, 'in-progress', 'Phase 4: Verifying the app in the browser...');
      
      const diagResult = await RemoteExecutionService.diagnoseBuild(this.projectId, undefined, options?.abortSignal);

      if (!diagResult.success) {
         const errorList = diagResult.errors.join('\n- ');
         throw new Error(`Code compiled, but runtime verification failed:\n- ${errorList}`);
      }
      const policyWarning=backendProof?.policyWarning;
      if(policyWarning)await AppDatabaseBinding.updateOne({projectId:String(backendProject._id)},{$set:{policyWarning}});

      // --- SUCCESS ---
      
      // Create flag for auto-restart
      await RemoteExecutionService.exec(this.projectId, 'mkdir -p .bumpai && touch .bumpai/build_success');

      await this.broadcastStep(
        stepId,
        'completed',
        policyWarning
          ?'Website built successfully with database policy warnings. Review Data → Policies; these security tests did not pass.'
          :invitationWarning
          ? 'Build and runtime checks passed. Authentication invitations still need an update.'
          : designReport.warnings.length > 0
          ? 'Build & Runtime checks passed with a visual composition warning.'
          : 'Build, visual composition, and Runtime checks passed.',
      );
      updateBuildOutcome(true);
      if (authUiIntent) await AppAuthUiIntent.updateOne({ projectId: String(backendProject._id), id: authUiIntent.id, status: 'dispatched' }, { $set: { status: 'applied' } });
      console.log(`\n\n✅ [BuildTool] BUILD WAS SUCCESSFUL for project: ${this.projectId}\n\n`);

      // Presentation only. A build that could not resolve a colour keeps the
      // last captured one rather than reverting app emails to unbranded.
      const brandColor = appBrandColor(diagResult.brand?.color);
      const project = await ProjectMetadata.findOneAndUpdate(
        { aiProjectId: this.projectId },
        { hasSuccessfulBuild: true, ...(brandColor ? { brandColor } : {}) },
        { returnDocument: 'after' }
      ).select('+activeVitePodId');

      // Capture and upload screenshot (non-blocking, don't fail the build if this fails)
      this.captureScreenshot().catch(e => {
        console.warn(`[BuildTool] Warning: Failed to capture screenshot: ${e.message}`);
      });

      // ✅ FIX: Do NOT restart Vite or trigger 'server_restarting' here.
      // Vite is already running in the background and HMR will seamlessly 
      // update the UI without flashing a loading screen.
      logBuildTool(`[BuildTool] Checks passed. Skipping Vite restart to preserve HMR...`);
      
      // We still broadcast the URL just in case it's the very first build
      // so the frontend knows to unhide the iframe.
      const isCloud = process.env.NODE_ENV === 'production';
      let publicUrl = '';
      
      if (isCloud) {
          if (process.env.RUNNER_POOL_V2 === 'true') {
              const identity = await RemoteExecutionService.getControlIdentity(this.projectId);
              if (!identity.publicUrl) throw new Error('Runner V2 public preview URL is not configured');
              publicUrl = identity.publicUrl;
          } else {
              const devDomain = process.env.DEV_SERVER_DOMAIN;
              if (!devDomain) throw new Error('DEV_SERVER_DOMAIN is required in production');
              if (project && project.activeVitePodId) {
                  publicUrl = `https://pw-vite-${project.activeVitePodId.toLowerCase()}.${devDomain}`;
              } else {
                  publicUrl = `https://proj-${this.projectId.toLowerCase()}.${devDomain}`;
              }
          }
      } else {
          publicUrl = viteServerManager.getProjectUrl(this.projectId) || '';
      }

      if (publicUrl) {
          sendToSession(this.sessionId, { type: 'preview_url_update', url: publicUrl, isAlreadyRunning: true });
      }

      if (designReport.warnings.length > 0) {
        return '✅ Build successful. Application compiled and passed basic runtime verification. Preview is live. Deep Security Scan and full authenticated UI journeys are separate; do not claim they ran.\n\n' +
          `⚠️ **Visual design review required:**\n- ${designReport.warnings.join('\n- ')}\n\n` +
          'Inspect the preview and make targeted source changes if the composition needs improvement. ' +
          'Do not call `build_project` again unless you changed a source file.' + invitationWarning + (policyWarning?`\n\nDatabase policy warnings (RLS stays enabled):\n- ${policyWarning.issues.join('\n- ')}\n${policyWarning.recommendation}`:'');
      }

      return '✅ Build successful. Application compiled and passed basic runtime, navigation and visual composition checks. Preview is live. Deep Security Scan and full authenticated UI journeys are separate; do not claim they ran.' + invitationWarning + (policyWarning?`\n\nDatabase policy warnings (RLS stays enabled; policy tests did NOT pass):\n- ${policyWarning.issues.join('\n- ')}\n${policyWarning.recommendation}`:'');

    } catch (error: any) {
      if (options?.abortSignal?.aborted) throw new Error('AbortError');
      const msg = error.message || String(error);
      const failureDetail = sanitizeGenerationDiagnostic(error);
      updateBuildOutcome(false, failureDetail);
      errorBuildTool(`[BuildTool] Failed: ${msg}`);
      console.log(`\n\n❌ [BuildTool] BUILD FAILED for project: ${this.projectId}\nError: ${msg}\n\n`);
      
      await this.broadcastStep(`build-err-${Date.now()}`, 'failed', failureDetail);

      const runnerUnavailable = /Remote operation failed[^\n]*(?:unavailable|\b5\d\d\b|ECONNREFUSED|ECONNRESET|ETIMEDOUT)|runner[^\n]*(?:unavailable|not ready|disconnected)/i.test(msg);
      const nextAction = runnerUnavailable
        ? 'The runner is temporarily unavailable. Do not call `build_project` again in this response. Explain the temporary infrastructure failure and stop.'
        : 'Fix the reported source error before retrying the build. Never retry an unchanged build.';

      throw new Error(
        `❌ **BUILD FAILURE**\n\n${msg}\n\n🔧 **AI Action Required:** ${nextAction}`,
        { cause: error },
      );
    }
  }

  private async readRouteSourceFiles(): Promise<RouteSourceFile[]> {
    const listedFiles = await RemoteExecutionService.listFiles(this.projectId, 'src', true);
    const sourcePaths = [...new Set(
      listedFiles
        .map((file) => file.replace(/\\/g, '/').replace(/^\.?\//, '').replace(/^app\//, ''))
        .filter((file) => /\.[cm]?[jt]sx?$/i.test(file))
        .map((file) => file.startsWith('src/') ? file : `src/${file}`),
    )];

    const files: RouteSourceFile[] = [];
    const readConcurrency = 4;
    for (let index = 0; index < sourcePaths.length; index += readConcurrency) {
      const batch = await Promise.all(
        sourcePaths.slice(index, index + readConcurrency).map(async (path) => ({
          path,
          content: await RemoteExecutionService.readFile(this.projectId, path),
        })),
      );
      files.push(...batch);
    }
    return files;
  }

  private async captureScreenshot(): Promise<void> {
    try {
      console.log(`[BuildTool] 📸 Starting screenshot capture for project ${this.projectId}...`);

      // Capture and upload screenshot
      await ScreenshotService.captureAndUpload(this.projectId);

      // Mark screenshot as available in project metadata
      await ScreenshotService.markScreenshotAvailable(this.projectId);

      console.log(`[BuildTool] ✅ Screenshot saved and available for project ${this.projectId}`);
    } catch (error: any) {
      console.error(`[BuildTool] ❌ Screenshot capture failed:`, error.message);
      throw error;
    }
  }
}
