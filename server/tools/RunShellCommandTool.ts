// File: server/tools/RunShellCommandTool.ts
import * as path from 'path';
import { logRunShellCommand, errorRunShellCommand } from '../utils/FileLogger.js';
import { PackageManagerDetector } from '../utils/PackageManagerDetector.js';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';

interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export interface StructuredResponse {
  success: boolean;
  data?: any;
  error?: {
    type: string;
    message: string;
    details?: any;
  };
}

export class RunShellCommandTool {
  name = 'run_shell_command';
  description = 'Execute shell commands on the remote environment.';
  private projectId: string;
  
  constructor(workingDir: string) {
    const folderName = path.basename(workingDir);
    this.projectId = folderName.replace('project-', '');
  }

  toGeminiFunction() {
    return {
      name: this.name,
      description: this.description,
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The shell command to execute' }
        },
        required: ['command']
      }
    };
  }

  async execute(params: { command: string }, options?: ToolCallOptions): Promise<StructuredResponse> {
    let restartVite = false;
    const { command } = params;
    logRunShellCommand(`[RunShellCommandTool] EXECUTE START - Command: ${command}, Project: ${this.projectId}`);

    try {
      if (options?.abortSignal?.aborted) throw new Error('AbortError');
      this.validateCommand(command);
      
      const packageDetection = PackageManagerDetector.detect(command);
      const isPackageCommand = packageDetection.isPackageCommand && packageDetection.command?.requiresServerRestart;

      // 1. If Package Install: Stop Vite first (locks files)
      if (isPackageCommand) {
        logRunShellCommand(`[RunShellCommandTool] 📦 Package command detected. Stopping Vite...`);
        try {
            await RemoteExecutionService.stopVite(this.projectId);
            restartVite = true;
        } catch(e) { /* ignore if already stopped */ }
      }

      // 2. ✅ REMOTE EXEC
      const result = await RemoteExecutionService.exec(this.projectId, command, options?.abortSignal);

      if (result.success) {
        return { success: true, data: { output: result.stdout, stderr: result.stderr } };
      } else {
        return { 
            success: false, 
            error: { type: 'ExecutionError', message: 'Command failed', details: result } 
        };
      }

    } catch (error) {
      if (options?.abortSignal?.aborted) throw new Error('AbortError');
      const errorMessage = error instanceof Error ? error.message : String(error);
      errorRunShellCommand(`[RunShellCommandTool] Error: ${errorMessage}`);
      return {
        success: false,
        error: { type: 'UnexpectedError', message: errorMessage }
      };
    } finally {
      if (restartVite) await RemoteExecutionService.startVite(this.projectId).catch(() => {
        errorRunShellCommand('[RunShellCommandTool] Vite could not restart after the package operation.');
      });
    }
  }

  private validateCommand(command: string): void {
    if (!command || command.trim().length === 0) throw new Error('Command empty');
    
    const dangerousPatterns = [ 
      /rm\s+-rf\s+\//, 
      /mkfs/, /dd\s+if=/ 
    ]; // Basic sanity check, though Agent also checks
    
    if (dangerousPatterns.some(p => p.test(command))) {
      throw new Error(`Command '${command}' is blocked for security.`);
    }

    // Block interactive dev servers
    if (/\bnpm\s+run\s+dev\b/.test(command) || (/\bvite\b/.test(command) && !command.includes('build'))) {
        throw new Error("Do not run 'npm run dev' or 'vite' directly. The system manages the dev server automatically.");
    }
  }
}
