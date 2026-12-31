// File: server/services/SocketManager.ts
import { WebSocket } from 'ws';
import Redis from 'ioredis';
import { activeRequests, advancedRequestManager } from '../ai-engine/index.js';
import { isLocalMode } from '../local/config.js';
import { isGenerationShutdownStarted } from './generationLifecycle.js';

// In-memory session <-> sockets mapping (Local to this specific pod)
// Map<SessionID, Set<WebSocket>>
const localClients: Map<string, Set<WebSocket>> = new Map();
const sessionSubscriptions = new Map<string, Promise<unknown>>();

// --- REDIS PUB/SUB CONFIGURATION ---
const REDIS_URI = process.env.REDIS_URI || '';
const USE_REDIS = !!REDIS_URI;
const POD_ID = process.env.HOSTNAME || `local-${Math.random().toString(36).substring(7)}`;

let pubClient: Redis | null = null;
let subClient: Redis | null = null;
const localAiSessions = new Map<string, string>();
const localLocks = new Set<string>();
const AI_LEASE_SECONDS = 15 * 60;

if (USE_REDIS) {
    try {
        console.log(`[SocketManager][${POD_ID}] 🔌 Initializing Redis Pub/Sub...`);
        pubClient = new Redis(REDIS_URI);
        subClient = new Redis(REDIS_URI);

        subClient.subscribe('global:control', (err) => {
            if (err) console.error(`[SocketManager][${POD_ID}] ❌ Failed to subscribe to global:control`, err);
            else console.log(`[SocketManager][${POD_ID}] 📻 Subscribed to global:control channel`);
        });

        subClient.on('message', (channel, message) => {
            if (channel === 'global:control') {
                try {
                    const data = JSON.parse(message);
                    if (data.type === 'cancel_request' && data.sessionId) {
                        const controller = activeRequests.get(data.sessionId);
                        if (controller) {
                            console.log(`[SocketManager][${POD_ID}] 🛑 Received global cancel signal for session: ${data.sessionId}. Aborting...`);
                            controller.abort();
                            activeRequests.delete(data.sessionId);
                        }
                    }
                } catch (e) {
                    console.error(`[SocketManager] Failed to process global control message:`, e);
                }
                return;
            }

            if (channel.startsWith('session:')) {
                const sessionId = channel.split(':')[1];
                const data = JSON.parse(message);
                
                // If this pod happens to have the user connected, forward the message!
                const sockets = localClients.get(sessionId);
                if (sockets && sockets.size > 0) {
                    let sentCount = 0;
                    sockets.forEach(ws => {
                        if (ws.readyState === WebSocket.OPEN) {
                            ws.send(message); // Send raw string
                            sentCount++;
                        }
                    });
                    
                    const type = data.type;
                    if (type === 'build_step' || type === 'build_status_update' || type === 'server_restarting' || type === 'checkpoint_restored') {
                       console.log(`[SocketManager][${POD_ID}] 🎯 Forwarded Redis '${type}' to ${sentCount} local client(s) in session: ${sessionId}`);
                    }
                }
            }
        });

        pubClient.on('error', (err) => console.error(`[SocketManager] Redis Pub Error:`, err));
        subClient.on('error', (err) => console.error(`[SocketManager] Redis Sub Error:`, err));
        
        // --- ADDED: Reconnection Logging ---
        pubClient.on('reconnecting', () => console.log(`[SocketManager][${POD_ID}] 🔄 Redis Pub Reconnecting...`));
        subClient.on('reconnecting', () => console.log(`[SocketManager][${POD_ID}] 🔄 Redis Sub Reconnecting...`));
        pubClient.on('ready', () => console.log(`[SocketManager][${POD_ID}] ✅ Redis Pub Ready.`));
        subClient.on('ready', () => console.log(`[SocketManager][${POD_ID}] ✅ Redis Sub Ready.`));

    } catch (e) {
        console.error(`[SocketManager][${POD_ID}] ❌ Failed to initialize Redis. Falling back to local-only mode.`, e);
    }
}

export async function registerClient(sessionId: string, ws: WebSocket): Promise<void> {
  if (!sessionId) return;
  
  if (!localClients.has(sessionId)) {
    localClients.set(sessionId, new Set());
    
    // Subscribe to this session's channel on Redis if we are the first client on this pod
    if (USE_REDIS && subClient) {
        sessionSubscriptions.set(sessionId, subClient.subscribe(`session:${sessionId}`).then(() => {
            console.log(`[SocketManager][${POD_ID}] 📻 Subscribed to Redis channel: session:${sessionId}`);
        }));
    }
  }
  localClients.get(sessionId)?.add(ws);
  // A fresh HTTP stream must be subscribed before its first command can emit
  // events from another pod. WebSocket clients benefit from the same ordering.
  try {
    await sessionSubscriptions.get(sessionId);
  } catch (error) {
    unregisterClient(sessionId, ws);
    throw error;
  }
  console.log(`[SocketManager][${POD_ID}] 🔌 Client registered for session: ${sessionId}. Total local clients: ${localClients.get(sessionId)?.size}`);
}

export function unregisterClient(sessionId: string, ws: WebSocket) {
  if (localClients.has(sessionId)) {
    const sessionClients = localClients.get(sessionId);
    sessionClients?.delete(ws);
    
    const remaining = sessionClients?.size || 0;
    console.log(`[SocketManager][${POD_ID}] 🔌 Client unregistered for session: ${sessionId}. Remaining: ${remaining}`);
    
    if (remaining === 0) {
      localClients.delete(sessionId);
      sessionSubscriptions.delete(sessionId);
      
      // Unsubscribe from Redis to save bandwidth
      if (USE_REDIS && subClient) {
          subClient.unsubscribe(`session:${sessionId}`);
          console.log(`[SocketManager][${POD_ID}] 🔇 Unsubscribed from Redis channel: session:${sessionId}`);
      }
    }
    return true;
  }
  return false;
}

/**
 * Sends a message to a specific session.
 * If Redis is active, it broadcasts to the cluster. 
 * If no Redis, it falls back to local routing (which fails in multi-pod).
 */
export function sendToSession(sessionId: string, data: object) {
  const messageStr = JSON.stringify(data);

  if (USE_REDIS && pubClient) {
      // Broadcast to entire cluster
      // The subClient on the correct pod will pick it up and route it
      pubClient.publish(`session:${sessionId}`, messageStr).catch(err => {
          console.error(`[SocketManager][${POD_ID}] ❌ Failed to publish to Redis:`, err);
      });
  } else {
      // Fallback: Local routing only
      const sockets = localClients.get(sessionId);
      if (!sockets || sockets.size === 0) return;

      let sentCount = 0;
      sockets.forEach(ws => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(messageStr);
          sentCount++;
        }
      });

      const type = (data as any).type;
      if (type === 'build_step' || type === 'build_status_update' || type === 'server_restarting' || type === 'checkpoint_restored') {
         console.log(`[SocketManager][${POD_ID}] 🎯 (Local-Only) Sent '${type}' to ${sentCount} client(s) in session: ${sessionId}`);
      }
  }
}

// --- GLOBAL AI STATE TRACKING VIA REDIS ---

export async function setGlobalAiActiveState(sessionId: string, _status: string): Promise<boolean> {
    if (isGenerationShutdownStarted()) return false;
    if (USE_REDIS && pubClient) {
        try {
            // Expiry bounds crash recovery. Live generations renew their own lease.
            // Use 'NX' (Not eXists) to create an atomic lock. Returns 'OK' if acquired, null if blocked.
            const result = await pubClient.set(`active_ai:${sessionId}`, POD_ID, 'EX', AI_LEASE_SECONDS, 'NX');
            if (result === 'OK') localAiSessions.set(sessionId, POD_ID);
            return result === 'OK';
        } catch (e) {
            console.error(`[SocketManager] Failed to set global AI state:`, e);
            return false;
        }
    }
    return true;
}

/** Renew this request's marker until the source checkpoint and billing cleanup finish. */
export async function identifyGlobalAiRequest(sessionId: string, requestId: string, onLeaseLost: () => void) {
    const owner = `${POD_ID}:${requestId}`;
    const client = pubClient;
    if (!client) {
        localAiSessions.set(sessionId, owner);
        return () => {};
    }
    const key = `active_ai:${sessionId}`;
    const bound = await client.eval(`
        if redis.call('GET', KEYS[1]) == ARGV[1] then
            return redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
        end`, 1, key, POD_ID, owner, AI_LEASE_SECONDS);
    if (bound !== 'OK') throw new Error('Could not confirm ownership of the active build.');
    localAiSessions.set(sessionId, owner);
    let renewing = false;
    let stopped = false;
    const timer = setInterval(async () => {
        if (renewing) return;
        renewing = true;
        try {
            const renewed = await client.eval(`
                if redis.call('GET', KEYS[1]) == ARGV[1] then
                    return redis.call('EXPIRE', KEYS[1], ARGV[2])
                end
                return 0`, 1, key, owner, AI_LEASE_SECONDS);
            if (!stopped && renewed !== 1) {
                clearInterval(timer);
                onLeaseLost();
            }
        } catch {
            console.warn('[SocketManager] Generation lease renewal unavailable. Will retry.');
        } finally {
            renewing = false;
        }
    }, 60_000);
    timer.unref();
    return () => { stopped = true; clearInterval(timer); };
}

export async function clearGlobalAiActiveState(sessionId: string, expectedRequestId?: string | null): Promise<void> {
    const lockValue = localAiSessions.get(sessionId);
    if (!lockValue) return;
    if (expectedRequestId !== undefined && lockValue !== (expectedRequestId === null ? POD_ID : `${POD_ID}:${expectedRequestId}`)) return;
    if (USE_REDIS && pubClient) {
        try {
            // An expired generation must not release another request's lock.
            const script = `
                if redis.call("get", KEYS[1]) == ARGV[1] then
                    return redis.call("del", KEYS[1])
                else
                    return 0
                end
            `;
            const result = await pubClient.eval(script, 1, `active_ai:${sessionId}`, lockValue);
            if (result === 0) {
                console.warn(`[SocketManager][${POD_ID}] ⚠️ Did not clear AI state for session ${sessionId} as it is owned by another pod.`);
            }
        } catch (e) {
            console.error(`[SocketManager] Failed to clear global AI state:`, e);
        }
    }
    if (localAiSessions.get(sessionId) === lockValue) localAiSessions.delete(sessionId);
}

export async function getGlobalAiActiveState(sessionId: string): Promise<string | null> {
    if (USE_REDIS && pubClient) {
        try {
            return await pubClient.get(`active_ai:${sessionId}`);
        } catch (e) {
            console.error(`[SocketManager] Failed to get global AI state:`, e);
            return null;
        }
    }
    return null;
}

export async function getSessionGenerationState(sessionId: string) {
    const local = advancedRequestManager.getActiveRequests().find(request => request.sessionId === sessionId);
    const lock = await getGlobalAiActiveState(sessionId);
    const lease = lock || localAiSessions.get(sessionId);
    const requestId = /:([\w-]{1,128})$/.exec(lease ?? '')?.[1] ?? local?.id;
    return {
        isAiActive: Boolean(lock || requestId || activeRequests.has(sessionId)),
        activeRequest: requestId ? {
            requestId,
            status: local?.id === requestId ? local.status : 'streaming' as const,
            buildDetected: local?.id === requestId && local.metadata.buildDetected === true,
        } : null,
    };
}

export async function acquireLock(key: string, ttlSeconds: number = 60): Promise<boolean> {
    if (isGenerationShutdownStarted()) return false;
    if (USE_REDIS && pubClient) {
        try {
            // Use POD_ID to identify lock ownership
            const result = await pubClient.set(key, POD_ID, 'EX', ttlSeconds, 'NX');
            if (result === 'OK' && isLocalMode()) localLocks.add(key);
            return result === 'OK';
        } catch (e) {
            console.error(`[SocketManager] Failed to acquire lock for ${key}:`, e);
            return true; // Fallback to allow if Redis fails
        }
    }
    return true; // Allow if no Redis
}

export async function releaseLock(key: string): Promise<void> {
    if (USE_REDIS && pubClient) {
        try {
            // Safe Deletion via Lua Script
            const script = `
                if redis.call("get", KEYS[1]) == ARGV[1] then
                    return redis.call("del", KEYS[1])
                else
                    return 0
                end
            `;
            const result = await pubClient.eval(script, 1, key, POD_ID);
            localLocks.delete(key);
            if (result === 0) {
                 console.warn(`[SocketManager][${POD_ID}] ⚠️ Did not release lock for ${key} as it is owned by another pod.`);
            }
        } catch (e) {
            console.error(`[SocketManager] Failed to release lock for ${key}:`, e);
        }
    }
}

export async function broadcastCancelRequest(sessionId: string): Promise<void> {
    if (USE_REDIS && pubClient) {
        try {
            const payload = JSON.stringify({ type: 'cancel_request', sessionId });
            await pubClient.publish('global:control', payload);
            console.log(`[SocketManager][${POD_ID}] 📢 Broadcasted global cancel signal for session: ${sessionId}`);
        } catch (e) {
            console.error(`[SocketManager] Failed to broadcast cancel request:`, e);
        }
    }
}

/** Cloud releases drained generation markers; local reload also releases helper locks.
 * Other cloud operations retain their normal resource-lock finalizers/expiry. */
export async function clearProcessLocks(): Promise<void> {
    await Promise.all([
        ...[...localAiSessions.keys()].map(sessionId => clearGlobalAiActiveState(sessionId)),
        ...(isLocalMode() ? [...localLocks].map(key => releaseLock(key)) : []),
    ]);
}

export async function clearLocalProcessLocks(): Promise<void> {
    if (isLocalMode()) await clearProcessLocks();
}
