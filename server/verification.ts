// File: server/verification.ts
import { spawn } from 'child_process';
import { processManager } from './services/ProcessManager.js'; // ✅ IMPORT ADDED

// ✅ Added projectId parameter
export async function runBuildCheck(projectRoot: string, projectId: string): Promise<string | null> {
  console.log(`🚀 [Verification] Starting Vite build check for project ${projectId} in: ${projectRoot}`);
  
  return new Promise((resolve) => {
    const buildProcess = spawn('npm', ['run', 'build'], {
      cwd: projectRoot,
      shell: true,
    });

    // ✅ REGISTER PROCESS
    const processId = `build-${projectId}-${Date.now()}`;
    processManager.register(processId, buildProcess, projectId, 'build');

    let stderr = '';
    buildProcess.stdout.on('data', (data) => { stderr += data.toString(); });
    buildProcess.stderr.on('data', (data) => { stderr += data.toString(); });

    buildProcess.on('close', (code) => {
      if (code === 0) {
        console.log('✅ [Verification] Build check successful.');
        resolve(null);
      } else {
        console.error(`❌ [Verification] Build check failed (Code ${code}).`);
        resolve(stderr.slice(-2000) || `Build failed with exit code ${code}`);
      }
    });
  });
}

export async function runRuntimeCheck(port?: string): Promise<string | null> {
    return null; 
}