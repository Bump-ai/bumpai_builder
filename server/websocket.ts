// File: server/websocket.ts
import { Server } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { IncomingMessage } from 'http';

import { ViteServerManager } from './services/vite/ViteServerManager.js';
import { unregisterClient } from './services/SocketManager.js';
import { authenticateToken, authenticateShareToken } from './websocket/auth.js';
import { handleRegister } from './websocket/handlers/register.js';
import { handleStartDevServer } from './websocket/handlers/devServer.js';
import { handleGetProjectFiles } from './websocket/handlers/fileSystem.js';
import { handleGenerate } from './websocket/handlers/generate.js';
import { handlePlanAnswers, handlePlanApprove, handlePlanRevision, handlePlanSkip, handlePlanStart } from './websocket/handlers/plan.js';
import { randomUUID } from 'node:crypto';
import { isLocalShutdownStarted } from './local/generationLifecycle.js';

export function initWebSocketServer(server: Server, viteServerManagerArg: ViteServerManager) {
  const wss = new WebSocketServer({ server, maxPayload: 2 * 1024 * 1024 });

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    const podId = process.env.HOSTNAME || 'unknown-pod';
    console.log(`[WebSocket][${podId}] 🔌 Client connected. Waiting for handshake... (IP: ${req.socket.remoteAddress})`);

    let connectionSessionId: string | null = null;
    let userId: string | null = null;
    let shareTokenRole: string | null = null;
    let shareTokenProjectId: string | null = null;
    let isAuthenticated = false;
    let keepAliveInterval: NodeJS.Timeout | null = null;
    const connectionId = randomUUID();

    const authTimeout = setTimeout(() => {
      if (!isAuthenticated) {
        console.warn(`[WebSocket][${podId}] ⏱️ Auth Timeout. Closing connection.`);
        ws.send(JSON.stringify({ type: 'error', error: 'Authentication timeout', code: 'AUTH_TIMEOUT' }));
        ws.close(1008, 'Authentication timeout');
      }
    }, 5000);

    const pingInterval = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
        // Native ping/pong is invisible to browser JavaScript.
        if (isAuthenticated) ws.send(JSON.stringify({ type: 'builder_heartbeat' }));
      }
    }, 30000);

    ws.on('message', async (message: string) => {
      try {
        const data = JSON.parse(message.toString());
        if (isLocalShutdownStarted()) {
          ws.send(JSON.stringify({ type: 'error', code: 'LOCAL_SERVER_RESTARTING', message: 'Local server is restarting. Reconnect to continue.' }));
          return;
        }
        console.log(`[WebSocket][${podId}] 📥 Received message type: ${data.type}`);

        if (data.type === 'authenticate') {
          console.log(`[WebSocket][${podId}] 🔐 Processing Authentication...`);
          try {
            userId = await authenticateToken(data.token);
            isAuthenticated = true;
            clearTimeout(authTimeout);
            console.log(`[WebSocket][${podId}] ✅ Authenticated User: ${userId}`);
            ws.send(JSON.stringify({ type: 'authenticated', userId }));
          } catch (authErr: any) {
            if (data.share_token) {
              const shareInfo = await authenticateShareToken(data.share_token);
              if (shareInfo) {
                userId = `share:${shareInfo.projectId}`;
                shareTokenRole = shareInfo.role;
                shareTokenProjectId = shareInfo.projectId;
                isAuthenticated = true;
                clearTimeout(authTimeout);
                console.log(`[WebSocket][${podId}] ✅ Authenticated via share token for project: ${shareInfo.projectId}`);
                ws.send(JSON.stringify({ type: 'authenticated', userId, shareTokenRole }));
              } else {
                console.error(`[WebSocket][${podId}] ❌ Invalid share token`);
                ws.send(JSON.stringify({ type: 'error', code: 'INVALID_SHARE_TOKEN', message: 'Invalid or expired share link' }));
                ws.close(1008, 'Invalid share token');
              }
            } else {
              console.error(`[WebSocket][${podId}] ❌ JWT Verification Failed:`, authErr.message);
              ws.send(JSON.stringify({ type: 'error', code: 'INVALID_TOKEN', message: 'Authentication failed' }));
              ws.close(1008, 'Invalid token');
            }
          }
          return;
        }

        if (!isAuthenticated || !userId) {
          console.warn(`[WebSocket][${podId}] 🛡️ Blocked unauthenticated message: ${data.type}`);
          ws.send(JSON.stringify({ type: 'error', code: 'AUTH_REQUIRED', message: 'Not authenticated' }));
          return;
        }

        switch (data.type) {
          case 'register':
            connectionSessionId = await handleRegister(
              ws, 
              data, 
              userId, 
              podId, 
              viteServerManagerArg, 
              (interval) => { keepAliveInterval = interval; },
              shareTokenRole,
              shareTokenProjectId,
              connectionId
            );
            break;

          case 'start_dev_server':
            await handleStartDevServer(ws, data, userId, connectionSessionId, viteServerManagerArg, shareTokenRole);
            break;

          case 'getprojectfiles':
            await handleGetProjectFiles(ws, userId, connectionSessionId, shareTokenRole);
            break;

          case 'generate':
            await handleGenerate(ws, data, userId, viteServerManagerArg, shareTokenRole);
            break;

          case 'plan_start':
            await handlePlanStart(ws, data, userId, shareTokenRole);
            break;

          case 'plan_answers':
            await handlePlanAnswers(ws, data, userId, shareTokenRole);
            break;

          case 'plan_revision':
            await handlePlanRevision(ws, data, userId, shareTokenRole);
            break;

          case 'plan_approve':
            await handlePlanApprove(ws, data, userId, shareTokenRole);
            break;

          case 'plan_skip':
            await handlePlanSkip(ws, data, userId, shareTokenRole);
            break;
            
          default:
            console.warn(`[WebSocket][${podId}] ❓ Unknown message type: ${data.type}`);
        }

      } catch (error) {
        console.error('[WebSocket] Message processing error:', error);
      }
    });

    ws.on('close', () => {
      console.log(`[WebSocket] 🔌 Connection Closed.`);
      clearTimeout(authTimeout);
      clearInterval(pingInterval);
      if (keepAliveInterval) clearInterval(keepAliveInterval);
      if (connectionSessionId) {
        unregisterClient(connectionSessionId, ws);
      }
    });
  });
}
