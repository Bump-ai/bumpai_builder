import { ChatHistoryManager } from './chat-history.js';
import { sendToSession } from './services/SocketManager.js'; // ✅ Changed from broadcast
import { runBuildCheck } from './verification.js';
import { BuildState } from './models.js';
import { acquireRunnerHeavyWorkLease, type RenewableRunnerLease } from './services/runners/RunnerPresenceService.js';

const activeBuilds = new Set<string>();

export const scheduleWebBuild = (
  sessionId: string, 
  projectId: string, 
  projectRoot: string, 
  modifiedFiles: string[], 
  chatHistoryManager: ChatHistoryManager, 
  retry = false
): Promise<void> => {
  return new Promise(async (resolve, reject) => {
    // 1. Concurrency Check
    if (activeBuilds.has(sessionId)) {
      return reject(new Error('Build already in progress.'));
    }
    
    activeBuilds.add(sessionId);
    let currentStepId = '';
    let heavyWorkLease: RenewableRunnerLease | null = null;
    let heavyWorkLeaseTimer: ReturnType<typeof setInterval> | null = null;

    try {
      console.log(`[Build] Starting web build for Session: ${sessionId}, Project: ${projectId}`);

      // --- STAGE 1: COMPILE-TIME CHECK (TSC) ---
      let buildStep = {
        role: 'build', 
        status: 'in-progress', 
        stepId: `build-verify-${Date.now()}`,
        parts: [{ text: 'Running TypeScript compiler checks...' }],
      };
      currentStepId = buildStep.stepId;
      
      // Save to DB
      chatHistoryManager.addMessage('build', buildStep.parts[0].text, { stepId: buildStep.stepId, status: 'in-progress' });
      await chatHistoryManager.saveToDatabase();
      
      // ✅ FIX: Send ONLY to this session
      sendToSession(sessionId, { type: 'build_step', step: buildStep });

      // Run 'tsc --noEmit' to check types without generating files
      // OR run the actual build command 'npm run build'
      if (process.env.RUNNER_POOL_V2 === 'true') {
        heavyWorkLease = await acquireRunnerHeavyWorkLease(projectId, `build-${sessionId}`);
        heavyWorkLeaseTimer = setInterval(() => {
          heavyWorkLease?.refresh().catch(() => console.error('[Build] Heavy-work semaphore refresh failed'));
        }, 20_000);
      }
      const compileError = await runBuildCheck(projectRoot, projectId);
      if (compileError) {
        throw new Error(`Compile-time error detected:\n${compileError}`);
      }
      
      buildStep.status = 'completed';
      
      // ✅ FIX: Send ONLY to this session
      sendToSession(sessionId, { type: 'build_status_update', step: buildStep });

      // --- STAGE 2: SUCCESS ---
      const successMessageText = 'Successfully verified the application. Updates are live in the preview.';
      chatHistoryManager.addMessage('assistant', successMessageText);
      await chatHistoryManager.saveToDatabase();
      
      // ✅ FIX: Send ONLY to this session
      sendToSession(sessionId, { type: 'new_message', message: { role: 'model', parts: [{ text: successMessageText }] }});
      
      await new BuildState({ status: 'success', buildType: 'web' }).save();
      resolve();

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'An unknown error occurred';
      const failureMessage = 'Build failed.';
      
      // ✅ FIX: Send ONLY to this session
      sendToSession(sessionId, { type: 'build_status_update', step: { stepId: currentStepId, status: 'failed', parts: [{ text: failureMessage }] } });
      
      chatHistoryManager.addMessage('build', failureMessage, { stepId: currentStepId, status: 'failed' });
      await chatHistoryManager.saveToDatabase();
      
      await new BuildState({ status: 'failure', buildType: 'web', errorMessage }).save();
      reject(new Error(errorMessage));

    } finally {
      if (heavyWorkLeaseTimer) clearInterval(heavyWorkLeaseTimer);
      if (heavyWorkLease) await heavyWorkLease.release().catch(() => console.error('[Build] Heavy-work semaphore release failed'));
      activeBuilds.delete(sessionId);
    }
  });
};
