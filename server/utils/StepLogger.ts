import * as fs from 'fs/promises';
import * as path from 'path';

export interface StepLogEntry {
  timestamp: string;
  stepNumber: number;
  text?: string;
  reasoning?: string;
  toolCalls?: Array<{
    toolCallId: string;
    toolName: string;
    input: any;
  }>;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    reasoningTokens?: number;
    cachedInputTokens?: number;
  };
}

export class StepLogger {
  private sessionId: string;
  private stepsLogDir: string;
  private currentStep: number = 0;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
    // Create path: log/<sessionId>/steps_log/
    this.stepsLogDir = path.join(process.cwd(), 'log', sessionId, 'steps_log');
  }

  private async ensureLogDirectory(): Promise<void> {
    try {
      await fs.mkdir(this.stepsLogDir, { recursive: true });
    } catch (error) {
      console.error(`[StepLogger] Failed to create log directory ${this.stepsLogDir}:`, error);
      throw error;
    }
  }

  private formatTimestamp(): string {
    const now = new Date();
    return now.toISOString().replace('T', ' ').replace('Z', ' UTC');
  }

  private formatLogContent(entry: StepLogEntry): string {
    const lines: string[] = [];
    
    lines.push('='.repeat(80));
    lines.push(`STEP ${entry.stepNumber}`);
    lines.push(`Timestamp: ${entry.timestamp}`);
    lines.push('='.repeat(80));
    lines.push('');

    if (entry.text) {
      lines.push('--- AI TEXT RESPONSE ---');
      lines.push(entry.text);
      lines.push('');
    }

    if (entry.reasoning) {
      lines.push('--- REASONING/THINKING ---');
      lines.push(entry.reasoning);
      lines.push('');
    }

    if (entry.toolCalls && entry.toolCalls.length > 0) {
      lines.push('--- TOOL CALLS ---');
      entry.toolCalls.forEach((toolCall, index) => {
        lines.push(`\nTool Call ${index + 1}:`);
        lines.push(`  Name: ${toolCall.toolName}`);
        lines.push(`  Tool Call ID: ${toolCall.toolCallId}`);
        lines.push(`  Input Parameters:`);
        
        const inputStr = JSON.stringify(toolCall.input, null, 4);
        const indentedInput = inputStr.split('\n').map(line => `    ${line}`).join('\n');
        lines.push(indentedInput);
      });
      lines.push('');
    }

    if (entry.usage) {
      lines.push('--- TOKEN USAGE ---');
      if (entry.usage.inputTokens !== undefined) {
        lines.push(`  Input Tokens: ${entry.usage.inputTokens}`);
      }
      if (entry.usage.outputTokens !== undefined) {
        lines.push(`  Output Tokens: ${entry.usage.outputTokens}`);
      }
      if (entry.usage.totalTokens !== undefined) {
        lines.push(`  Total Tokens: ${entry.usage.totalTokens}`);
      }
      if (entry.usage.reasoningTokens !== undefined) {
        lines.push(`  Reasoning Tokens: ${entry.usage.reasoningTokens}`);
      }
      if (entry.usage.cachedInputTokens !== undefined) {
        lines.push(`  Cached Input Tokens: ${entry.usage.cachedInputTokens}`);
      }
      lines.push('');
    }

    lines.push('='.repeat(80));
    lines.push('');

    return lines.join('\n');
  }

  public async logStep(entry: Omit<StepLogEntry, 'timestamp' | 'stepNumber'>): Promise<void> {
    try {
      this.currentStep++;
      await this.ensureLogDirectory();

      const fullEntry: StepLogEntry = {
        ...entry,
        timestamp: this.formatTimestamp(),
        stepNumber: this.currentStep,
      };

      const logContent = this.formatLogContent(fullEntry);
      const logFileName = `step${this.currentStep}.log`;
      const logFilePath = path.join(this.stepsLogDir, logFileName);

      await fs.writeFile(logFilePath, logContent, 'utf-8');

      console.log(`[StepLogger] Logged step ${this.currentStep} to ${logFilePath}`);
    } catch (error) {
      console.error(`[StepLogger] Failed to write step log:`, error);
    }
  }

  public getCurrentStep(): number {
    return this.currentStep;
  }

  public resetStepCounter(): void {
    this.currentStep = 0;
  }
}
