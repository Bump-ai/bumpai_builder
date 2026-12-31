// File: server/services/ProcessManager.ts
import { ChildProcess, exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

interface TrackedProcess {
  process: ChildProcess;
  projectId: string;
  type: 'build' | 'shell' | 'other';
  startTime: number;
}

export class ProcessManager {
  private activeProcesses = new Map<string, TrackedProcess>();

  /**
   * Registers a process to be tracked.
   * Returns a cleanup function to remove it from tracking if it finishes naturally.
   */
  register(id: string, process: ChildProcess, projectId: string, type: 'build' | 'shell' | 'other') {
    this.activeProcesses.set(id, { process, projectId, type, startTime: Date.now() });
    
    // Auto-cleanup on exit
    process.on('close', () => {
      this.activeProcesses.delete(id);
    });

    return () => this.activeProcesses.delete(id);
  }

  /**
   * Kills all processes associated with a specific project.
   */
  async killProjectProcesses(projectId: string) {
    const promises: Promise<void>[] = [];
    
    for (const [id, data] of this.activeProcesses.entries()) {
      if (data.projectId === projectId) {
        console.log(`[ProcessManager] Killing ${data.type} process ${data.process.pid} for project ${projectId}`);
        promises.push(this.forceKill(data.process));
        this.activeProcesses.delete(id);
      }
    }
    
    await Promise.all(promises);
  }

  /**
   * Kills ALL tracked processes. Used during server shutdown.
   */
  async killAll() {
    console.log(`[ProcessManager] Killing all ${this.activeProcesses.size} active processes...`);
    const promises: Promise<void>[] = [];
    
    for (const [id, data] of this.activeProcesses.entries()) {
      promises.push(this.forceKill(data.process));
    }
    
    await Promise.all(promises);
    this.activeProcesses.clear();
  }

  /**
   * Cross-platform force kill logic
   */
  private async forceKill(proc: ChildProcess): Promise<void> {
    if (!proc || proc.killed) return;

    try {
      if (process.platform === 'win32' && proc.pid) {
        // Windows: taskkill is required to kill the process tree
        await execAsync(`taskkill /pid ${proc.pid} /T /F`);
      } else {
        // Linux/Mac: SIGKILL usually works, but if it's a shell spawn, we might need to kill the group.
        // For now, standard SIGKILL is usually sufficient for 'npm run build' spawned via spawn.
        proc.kill('SIGKILL');
      }
    } catch (error: any) {
      // Ignore "process not found" errors
      if (!error.message.includes('not found') && !error.message.includes('ESRCH')) {
        console.error(`[ProcessManager] Failed to kill process ${proc.pid}:`, error.message);
      }
    }
  }
}

export const processManager = new ProcessManager();