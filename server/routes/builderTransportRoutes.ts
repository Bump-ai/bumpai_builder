import express from 'express';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import { Session } from '../models.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { checkProjectAccess } from '../utils/workspaceUtils.js';
import { sendToSession, unregisterClient } from '../services/SocketManager.js';
import { viteServerManager } from '../services/vite/ViteServerManager.js';
import { handleRegister } from '../websocket/handlers/register.js';
import { handleStartDevServer } from '../websocket/handlers/devServer.js';
import { handleGetProjectFiles } from '../websocket/handlers/fileSystem.js';
import { handleGenerate } from '../websocket/handlers/generate.js';
import { handlePlanAnswers, handlePlanApprove, handlePlanRevision, handlePlanSkip, handlePlanStart } from '../websocket/handlers/plan.js';
import { createRunnerPresenceLease } from '../services/runners/RunnerPresenceService.js';
import RunnerInstance from '../models/RunnerInstance.mongoose.js';

const router = express.Router();
const commandTypes = new Set([
  'start_dev_server', 'getprojectfiles', 'generate', 'plan_start',
  'plan_answers', 'plan_revision', 'plan_approve', 'plan_skip',
]);

async function authorizedSession(sessionId: string, userId: string, projectId?: string) {
  if (!/^[a-f\d]{24}$/i.test(sessionId)) return null;
  const session = await Session.findById(sessionId);
  if (!session) return null;
  const project = await ProjectMetadata.findById(session.projectMetadataId);
  if (!project || project.status === 'deleted') return null;
  if (projectId && String(project._id) !== projectId) return null;
  const { hasAccess } = await checkProjectAccess(project, userId);
  return hasAccess ? { session, project } : null;
}

// Explicit browser acknowledgements work identically for WS and SSE. Neither
// an open server socket nor the account's login heartbeat proves tab presence.
router.post('/presence', async (req, res) => {
  if (process.env.RUNNER_POOL_V2 !== 'true') return res.json({ enabled: false });
  const { sessionId, projectId, clientId, release } = req.body || {};
  if (typeof clientId !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(clientId) ||
      typeof sessionId !== 'string' || typeof projectId !== 'string') {
    return res.status(400).json({ error: 'Invalid builder presence.' });
  }
  const authorized = await authorizedSession(sessionId, req.userId as string, projectId);
  if (!authorized) return res.status(403).json({ error: 'Project access denied.' });
  const project = authorized.project;
  const lease = createRunnerPresenceLease(String(project.aiProjectId), sessionId, req.userId as string, clientId);
  if (release === true) {
    await lease.release();
    return res.json({ released: true });
  }
  await lease.refresh();
  const runner = project.activeRunnerId ? await RunnerInstance.findOne({
    environment: process.env.BUMPAI_ENVIRONMENT?.toLowerCase(), runnerId: project.activeRunnerId,
    projectId: project._id, leaseVersion: project.runnerLeaseVersion,
    state: { $in: ['ACTIVE', 'IDLE'] },
  }).select('serviceName').lean() : null;
  return res.json({
    enabled: true,
    state: runner ? 'active' : ['ready', 'active', 'idle'].includes(project.runnerStatus || '') ? 'none' : project.runnerStatus || 'none',
    previewUrl: runner && process.env.DEV_SERVER_DOMAIN ? `https://${runner.serviceName}.${process.env.DEV_SERVER_DOMAIN}` : null,
  });
});

// The existing builder handlers only require send(), readyState and close events.
// This adapter keeps their authorization and generation paths identical to WS.
function outboundSocket(send: (message: string) => void): WebSocket & { finish: () => void } {
  const socket = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN as number,
    send,
    finish() {
      socket.readyState = WebSocket.CLOSED;
      socket.emit('close');
    },
  });
  return socket as unknown as WebSocket & { finish: () => void };
}

router.get('/events/:sessionId', async (req, res) => {
  const sessionId = String(req.params.sessionId || '');
  const userId = req.userId as string;
  if (!await authorizedSession(sessionId, userId)) {
    return res.status(403).json({ error: 'Project access denied.' });
  }

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  res.write(': connected\n\n');

  const socket = outboundSocket((message) => {
    if (res.destroyed || res.writableEnded) return;
    if (res.writableLength > 4 * 1024 * 1024) {
      res.end();
      return;
    }
    res.write(`data: ${message}\n\n`);
  });
  let keepAlive: NodeJS.Timeout | null = null;
  let registered = false;
  const heartbeat = setInterval(() => {
    if (!res.destroyed && !res.writableEnded) res.write(': heartbeat\n\n');
  }, 15000);
  let closed = false;
  res.on('close', () => {
    closed = true;
    clearInterval(heartbeat);
    if (keepAlive) clearInterval(keepAlive);
    if (registered) unregisterClient(sessionId, socket);
    socket.finish();
  });

  try {
    const registeredId = await handleRegister(
      socket, { sessionId }, userId, process.env.HOSTNAME || 'http-fallback',
      viteServerManager, (interval) => {
        keepAlive = interval;
        if (closed) clearInterval(interval);
      },
    );
    if (!registeredId) {
      unregisterClient(sessionId, socket);
      res.end();
      return;
    }
    if (closed) {
      unregisterClient(sessionId, socket);
      return;
    }
    registered = true;
    socket.send(JSON.stringify({ type: 'authenticated', userId }));
  } catch (error) {
    console.error('[Builder HTTP] Event stream setup failed:', error);
    unregisterClient(sessionId, socket);
    socket.send(JSON.stringify({ type: 'error', message: 'Builder event stream failed.' }));
    res.end();
  }
});

router.post('/command', async (req, res) => {
  const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : '';
  const message = req.body?.message;
  const userId = req.userId as string;
  if (!message || typeof message !== 'object' || !commandTypes.has(message.type)) {
    return res.status(400).json({ error: 'Invalid Builder command.' });
  }
  const projectId = typeof message.payload?.projectId === 'string' ? message.payload.projectId : undefined;
  if (message.payload?.sessionId && message.payload.sessionId !== sessionId) {
    return res.status(400).json({ error: 'Builder session mismatch.' });
  }
  if (!await authorizedSession(sessionId, userId, projectId)) {
    return res.status(403).json({ error: 'Project access denied.' });
  }

  const socket = outboundSocket((raw) => {
    try { sendToSession(sessionId, JSON.parse(raw)); }
    catch (error) { console.error('[Builder HTTP] Invalid handler event:', error); }
  });
  const dispatch = async () => {
    switch (message.type) {
      case 'start_dev_server':
        return handleStartDevServer(socket, message, userId, sessionId, viteServerManager);
      case 'getprojectfiles':
        return handleGetProjectFiles(socket, userId, sessionId);
      case 'generate':
        return handleGenerate(socket, message, userId, viteServerManager);
      case 'plan_start':
        return handlePlanStart(socket, message, userId);
      case 'plan_answers':
        return handlePlanAnswers(socket, message, userId);
      case 'plan_revision':
        return handlePlanRevision(socket, message, userId);
      case 'plan_approve':
        return handlePlanApprove(socket, message, userId);
      case 'plan_skip':
        return handlePlanSkip(socket, message, userId);
    }
  };
  // Planning and generation can outlast Cloudflare's request timeout. Events
  // continue on the authenticated stream after this acceptance response.
  void dispatch().catch((error) => {
    console.error(`[Builder HTTP] ${message.type} failed:`, error);
    sendToSession(sessionId, {
      type: 'error', requestId: message.payload?.requestId,
      message: 'Builder request failed. Please try again.',
    });
  });
  return res.status(202).json({ accepted: true });
});

export default router;
