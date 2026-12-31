// File: server/utils/FileLogger.ts

import { promises as fs } from 'fs';
import * as path from 'path';

export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3
}

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  component: string;
  message: string;
}

export class FileLogger {
  private static instances: Map<string, FileLogger> = new Map();
  private logDir: string;
  private component: string;
  private minLevel: LogLevel;

  private constructor(component: string, minLevel: LogLevel = LogLevel.DEBUG) {
    this.component = component;
    this.minLevel = minLevel;
    this.logDir = path.join(process.cwd(), 'log');
    this.ensureLogDirectory();
  }

  // Factory methods for component-specific loggers
  public static forCoreScheduler(): FileLogger {
    return this.getInstance('CoreToolScheduler');
  }

  public static forEnhancedLangGraph(): FileLogger {
    return this.getInstance('EnhancedLangGraph');
  }

  public static forRunShellCommand(): FileLogger {
    return this.getInstance('RunShellCommand');
  }

  public static forEnhancedToolManager(): FileLogger {
    return this.getInstance('EnhancedToolManager');
  }

  public static forReadFileToolFixed(): FileLogger {
    return this.getInstance('ReadFileToolFixed');
  }

  public static forWriteFileTool(): FileLogger {
    return this.getInstance('WriteFileTool');
  }

  public static forReplaceInFileTool(): FileLogger {
    return this.getInstance('ReplaceInFileTool');
  }

  public static forRunShellCommandTool(): FileLogger {
    return this.getInstance('RunShellCommandTool');
  }

  public static forBuildTool(): FileLogger {
    return this.getInstance('BuildTool');
  }

  public static forToolManager(): FileLogger {
    return this.getInstance('ToolManager');
  }

  public static forMCPManager(): FileLogger {
    return this.getInstance('MCPManager');
  }

  public static forListFilesTool(): FileLogger {
    return this.getInstance('ListFilesTool');
  }

  public static forGenerateAppIdeaTool(): FileLogger {
    return this.getInstance('GenerateAppIdeaTool');
  }

  public static forGeneratePlanTool(): FileLogger {
    return this.getInstance('GeneratePlanTool');
  }

  public static forFileAppendTool(): FileLogger {
    return this.getInstance('FileAppendTool');
  }

  private static getInstance(component: string): FileLogger {
    if (!this.instances.has(component)) {
      this.instances.set(component, new FileLogger(component));
    }
    return this.instances.get(component)!;
  }

  private async ensureLogDirectory(): Promise<void> {
    try {
      await fs.mkdir(this.logDir, { recursive: true });
    } catch (error) {
      console.error(`Failed to create log directory: ${this.logDir}`, error);
    }
  }

  private formatLogEntry(level: LogLevel, message: string): string {
    const timestamp = new Date().toISOString().replace('T', ' ').replace('Z', '');
    const levelName = LogLevel[level].padEnd(5);
    return `[${timestamp}] [${levelName}] [${this.component}] ${message}`;
  }

  private getLogFileName(): string {
    const today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
    return `${this.component}-${today}.log`;
  }

  private async writeToFile(logEntry: string): Promise<void> {
    try {
      const logFile = path.join(this.logDir, this.getLogFileName());
      await fs.appendFile(logFile, logEntry + '\n', 'utf-8');
    } catch (error) {
      console.error(`Failed to write to log file for ${this.component}:`, error);
    }
  }

  // Core logging method
  public async log(level: LogLevel, message: string): Promise<void> {
    if (level < this.minLevel) {
      return;
    }

    const formattedEntry = this.formatLogEntry(level, message);
    await this.writeToFile(formattedEntry);
  }

  // Synchronous logging method for compatibility
  public logSync(level: LogLevel, message: string): void {
    if (level < this.minLevel) {
      return;
    }

    const formattedEntry = this.formatLogEntry(level, message);
    // Fire and forget - don't wait for the write to complete
    this.writeToFile(formattedEntry).catch(error => {
      console.error(`Async log write failed for ${this.component}:`, error);
    });
  }

  // Convenience methods
  public async debug(message: string): Promise<void> {
    await this.log(LogLevel.DEBUG, message);
  }

  public async info(message: string): Promise<void> {
    await this.log(LogLevel.INFO, message);
  }

  public async warn(message: string): Promise<void> {
    await this.log(LogLevel.WARN, message);
  }

  public async error(message: string): Promise<void> {
    await this.log(LogLevel.ERROR, message);
  }

  // Synchronous convenience methods
  public debugSync(message: string): void {
    this.logSync(LogLevel.DEBUG, message);
  }

  public infoSync(message: string): void {
    this.logSync(LogLevel.INFO, message);
  }

  public warnSync(message: string): void {
    this.logSync(LogLevel.WARN, message);
  }

  public errorSync(message: string): void {
    this.logSync(LogLevel.ERROR, message);
  }

  // Console.log compatible methods for easy replacement
  public consoleLog(...args: any[]): void {
    const message = args.map(arg =>
      typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
    ).join(' ');
    this.infoSync(message);
  }

  public consoleError(...args: any[]): void {
    const message = args.map(arg =>
      typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
    ).join(' ');
    this.errorSync(message);
  }

  public consoleWarn(...args: any[]): void {
    const message = args.map(arg =>
      typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
    ).join(' ');
    this.warnSync(message);
  }

  // Set minimum log level
  public setMinLevel(level: LogLevel): void {
    this.minLevel = level;
  }
}

// Convenience exports for easy replacement of console.log statements
export const coreSchedulerLogger = FileLogger.forCoreScheduler();
export const enhancedLangGraphLogger = FileLogger.forEnhancedLangGraph();
export const runShellCommandLogger = FileLogger.forRunShellCommand();
export const enhancedToolManagerLogger = FileLogger.forEnhancedToolManager();
export const readFileToolFixedLogger = FileLogger.forReadFileToolFixed();
export const writeFileToolLogger = FileLogger.forWriteFileTool();
export const replaceInFileToolLogger = FileLogger.forReplaceInFileTool();
export const runShellCommandToolLogger = FileLogger.forRunShellCommandTool();
export const buildToolLogger = FileLogger.forBuildTool();
export const toolManagerLogger = FileLogger.forToolManager();
export const mcpManagerLogger = FileLogger.forMCPManager();
export const listFilesToolLogger = FileLogger.forListFilesTool();
export const generateAppIdeaToolLogger = FileLogger.forGenerateAppIdeaTool();
export const generatePlanToolLogger = FileLogger.forGeneratePlanTool();
export const fileAppendToolLogger = FileLogger.forFileAppendTool();


// Drop-in replacement functions
export function logCoreScheduler(...args: any[]): void {
  coreSchedulerLogger.consoleLog(...args);
}

export function logEnhancedLangGraph(...args: any[]): void {
  enhancedLangGraphLogger.consoleLog(...args);
}

export function logRunShellCommand(...args: any[]): void {
  runShellCommandLogger.consoleLog(...args);
}

export function errorCoreScheduler(...args: any[]): void {
  coreSchedulerLogger.consoleError(...args);
}

export function errorEnhancedLangGraph(...args: any[]): void {
  enhancedLangGraphLogger.consoleError(...args);
}

export function errorRunShellCommand(...args: any[]): void {
  runShellCommandLogger.consoleError(...args);
}

export function warnCoreScheduler(...args: any[]): void {
  coreSchedulerLogger.consoleWarn(...args);
}

export function warnEnhancedLangGraph(...args: any[]): void {
  enhancedLangGraphLogger.consoleWarn(...args);
}

export function warnRunShellCommand(...args: any[]): void {
  runShellCommandLogger.consoleWarn(...args);
}

export function logEnhancedToolManager(...args: any[]): void {
  enhancedToolManagerLogger.consoleLog(...args);
}

export function errorEnhancedToolManager(...args: any[]): void {
  enhancedToolManagerLogger.consoleError(...args);
}

export function warnEnhancedToolManager(...args: any[]): void {
  enhancedToolManagerLogger.consoleWarn(...args);
}

export function logReadFileToolFixed(...args: any[]): void {
  readFileToolFixedLogger.consoleLog(...args);
}

export function errorReadFileToolFixed(...args: any[]): void {
  readFileToolFixedLogger.consoleError(...args);
}

export function warnReadFileToolFixed(...args: any[]): void {
  readFileToolFixedLogger.warnSync(args.join(' '));
}

export function logWriteFileTool(...args: any[]): void {
  writeFileToolLogger.infoSync(args.join(' '));
}

export function errorWriteFileTool(...args: any[]): void {
  writeFileToolLogger.errorSync(args.join(' '));
}

export function warnWriteFileTool(...args: any[]): void {
  writeFileToolLogger.warnSync(args.join(' '));
}

export function logReplaceInFileTool(...args: any[]): void {
  replaceInFileToolLogger.consoleLog(...args);
}

export function errorReplaceInFileTool(...args: any[]): void {
  replaceInFileToolLogger.consoleError(...args);
}

export function warnReplaceInFileTool(...args: any[]): void {
  replaceInFileToolLogger.consoleWarn(...args);
}

export function logToolManager(...args: any[]): void {
  toolManagerLogger.consoleLog(...args);
}

export function errorToolManager(...args: any[]): void {
  toolManagerLogger.consoleError(...args);
}

export function warnToolManager(...args: any[]): void {
  toolManagerLogger.consoleWarn(...args);
}

export function logMCPManager(...args: any[]): void {
  mcpManagerLogger.consoleLog(...args);
}

export function errorMCPManager(...args: any[]): void {
  mcpManagerLogger.consoleError(...args);
}

export function warnMCPManager(...args: any[]): void {
  mcpManagerLogger.consoleWarn(...args);
}

export function logBuildTool(...args: any[]): void {
  buildToolLogger.consoleLog(...args);
}

export function errorBuildTool(...args: any[]): void {
  buildToolLogger.consoleError(...args);
}

export function warnBuildTool(...args: any[]): void {
  buildToolLogger.consoleWarn(...args);
}

export function logListFilesTool(...args: any[]): void {
  listFilesToolLogger.consoleLog(...args);
}

export function errorListFilesTool(...args: any[]): void {
  listFilesToolLogger.consoleError(...args);
}

export function warnListFilesTool(...args: any[]): void {
  listFilesToolLogger.consoleWarn(...args);
}

export function logGenerateAppIdeaTool(...args: any[]): void {
  generateAppIdeaToolLogger.consoleLog(...args);
}

export function errorGenerateAppIdeaTool(...args: any[]): void {
  generateAppIdeaToolLogger.consoleError(...args);
}

export function logGeneratePlanTool(...args: any[]): void {
  generatePlanToolLogger.consoleLog(...args);
}

export function errorGeneratePlanTool(...args: any[]): void {
  generatePlanToolLogger.consoleError(...args);
}

export function logFileAppendTool(...args: any[]): void {
  fileAppendToolLogger.consoleLog(...args);
}

export function errorFileAppendTool(...args: any[]): void {
  fileAppendToolLogger.consoleError(...args);
}