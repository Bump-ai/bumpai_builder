import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_PENDING_SOCKET_ATTEMPTS, ServerMockBuilderClient } from '../src/lib/builder/server-client.js';

test('production Builder preserves an unsent prompt when WebSocket falls back to HTTP', () => {
  let fallbackConnections = 0;
  const socket = { close() {}, onclose: null, onerror: null };
  const pendingInput = { requestId: 'req-1', input: { prompt: 'Create an app' } };
  const client = Object.assign(Object.create(ServerMockBuilderClient.prototype), {
    mode: 'web-app',
    disposed: false,
    socket,
    socketConnectTimer: null,
    authenticated: false,
    reconnectAttempt: MAX_PENDING_SOCKET_ATTEMPTS - 1,
    pendingInput,
    snapshot: { sessionId: 'session-1', activeRequestId: 'req-1', phase: 'preparing', error: null },
    emitSnapshot() {},
    async connectHttpFallback() { fallbackConnections += 1; },
  });

  client.scheduleSocketReconnect(socket);

  assert.equal(fallbackConnections, 1);
  assert.equal(client.pendingInput, pendingInput);
  assert.equal(client.snapshot.activeRequestId, 'req-1');
  assert.equal(client.snapshot.phase, 'preparing');
  assert.equal(client.socket, null);
});
