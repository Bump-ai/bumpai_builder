// File: server/services/vite/ViteLocalRunner.ts
import { spawn, ChildProcess, exec } from 'child_process';
import * as net from 'net';
import * as fs from 'fs';
import { promisify } from 'util';
import { sendToSession } from '../SocketManager.js';

const execAsync = promisify(exec);

interface PortAllocation {
  projectId: string;
  port: number;
  inUse: boolean;
  lastUsed: Date;
  process?: ChildProcess;
  url?: string;
  sessionId?: string;
}

interface StartOptions {
  silent?: boolean;
  broadcastUrl?: boolean;
}

export class ViteLocalRunner {
  private portAllocations: Map<string, PortAllocation> = new Map();

  private readonly PORT_RANGE_START = 5173;
  private readonly PORT_RANGE_END = 5300;
  private readonly PORT_CLEANUP_INTERVAL = 30 * 60 * 1000;

  constructor() {
    setInterval(() => this.cleanupUnusedPorts(), this.PORT_CLEANUP_INTERVAL);
  }

  /**
   * Starts local Vite dev server
   */
  async startLocalServer(
    projectPath: string,
    projectId: string,
    sessionId: string,
    options: StartOptions,
    onStatusChange: (status: 'STOPPED' | 'BOOTING' | 'READY') => void
  ): Promise<void> {
    if (!fs.existsSync(projectPath)) return;

    const allocation = await this.allocatePort(projectId, sessionId);
    const url = `http://localhost:${allocation.port}`;

    if (allocation.process && !allocation.process.killed) {
      if (!options.silent && options.broadcastUrl) {
        sendToSession(sessionId, { type: 'preview_url_update', url, isAlreadyRunning: true });
      }
      return;
    }

    onStatusChange('BOOTING');

    const env = Object.fromEntries(Object.entries(process.env).filter(([_, v]) => v !== undefined));
    const isWindows = process.platform === 'win32';

    let cmd = isWindows ? 'cmd' : 'npm';
    let args = isWindows
      ? ['/c', 'npm', 'run', 'dev', '--', '--port', allocation.port.toString(), '--host']
      : ['run', 'dev', '--', '--port', allocation.port.toString(), '--host'];

    const viteProcess = spawn(cmd, args, {
      cwd: projectPath,
      stdio: 'pipe',
      shell: false,
      env: env as NodeJS.ProcessEnv
    });

    allocation.process = viteProcess;

    await this.waitForService(url, 15000);

    if (!options.silent && options.broadcastUrl) {
      sendToSession(sessionId, { type: 'preview_url_update', url, isAlreadyRunning: true });
    }

    onStatusChange('READY');

    viteProcess.on('close', () => {
      allocation.inUse = false;
      onStatusChange('STOPPED');
    });
  }

  /**
   * Stops local Vite server
   */
  async stopLocalServer(projectId: string): Promise<void> {
    const allocation = this.portAllocations.get(projectId);
    if (allocation && allocation.process) {
      try {
        if (process.platform === 'win32' && allocation.process.pid) {
          try { await execAsync(`taskkill /pid ${allocation.process.pid} /T /F`); } catch { }
        } else {
          allocation.process.kill('SIGKILL');
        }
      } catch (e) {
        console.error(e);
      }
      allocation.inUse = false;
      allocation.process = undefined;
      this.portAllocations.delete(projectId);
    }
  }

  /**
   * Stops all local servers
   */
  async stopAllServers(): Promise<void> {
    const promises = Array.from(this.portAllocations.keys()).map(id => this.stopLocalServer(id));
    await Promise.all(promises);
  }

  /**
   * Gets project URL if running
   */
  getProjectUrl(projectId: string): string | null {
    const allocation = this.portAllocations.get(projectId);
    if (allocation && allocation.inUse) {
      return `http://localhost:${allocation.port}`;
    }
    return null;
  }

  /**
   * Checks if port is available
   */
  private async isPortAvailable(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.once('listening', () => { server.close(() => resolve(true)); });
      server.listen(port, '0.0.0.0');
    });
  }

  /**
   * Finds an available port
   */
  private async findAvailablePort(): Promise<number> {
    const usedPorts = new Set(
      Array.from(this.portAllocations.values())
        .filter(a => a.inUse)
        .map(a => a.port)
    );
    for (let port = this.PORT_RANGE_START; port <= this.PORT_RANGE_END; port++) {
      if (!usedPorts.has(port)) {
        if (await this.isPortAvailable(port)) return port;
      }
    }
    throw new Error('No available ports.');
  }

  /**
   * Allocates a port for a project
   */
  private async allocatePort(projectId: string, sessionId: string): Promise<PortAllocation> {
    const existing = this.portAllocations.get(projectId);
    if (existing && existing.inUse) {
      existing.lastUsed = new Date();
      existing.sessionId = sessionId;
      return existing;
    }
    const port = await this.findAvailablePort();
    const newAllocation = { projectId, port, inUse: true, lastUsed: new Date(), sessionId };
    this.portAllocations.set(projectId, newAllocation);
    return newAllocation;
  }

  /**
   * Cleans up unused ports
   */
  private cleanupUnusedPorts(): void {
    const now = new Date();
    for (const [projectId, allocation] of this.portAllocations.entries()) {
      if (!allocation.inUse && (now.getTime() - allocation.lastUsed.getTime() > 30 * 60 * 1000)) {
        this.stopLocalServer(projectId);
      }
    }
  }

  /**
   * Waits for service to be available
   */
  private async waitForService(url: string, timeoutMs = 60000): Promise<boolean> {
    const start = Date.now();
    const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

    while (Date.now() - start < timeoutMs) {
      try {
        const controller = new AbortController();
        const id = setTimeout(() => controller.abort(), 2000);
        const res = await fetch(url, { signal: controller.signal });
        clearTimeout(id);
        if (res.status === 200 || res.status === 503) return true;
      } catch {
        // Service not ready yet
      }
      await delay(1500);
    }
    return false;
  }
}

export const viteLocalRunner = new ViteLocalRunner();
