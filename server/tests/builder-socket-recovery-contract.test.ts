import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

test('a pending Builder socket has bounded handshake retries and a terminal user-visible state', async () => {
  const client = await readFile(path.join(process.cwd(), 'src/lib/builder/server-client.ts'), 'utf8');
  const chat = await readFile(path.join(process.cwd(), 'src/components/builder/chat/chat-panel.tsx'), 'utf8');

  assert.match(client, /BUILDER_SOCKET_CONNECT_TIMEOUT_MS = 10_000/);
  assert.match(client, /MAX_PENDING_SOCKET_ATTEMPTS = 3/);
  assert.match(client, /this\.armSocketConnectTimeout\(socket\)/);
  assert.match(client, /Your request was not started, so it is safe to retry/);
  assert.match(chat, /Reconnecting to Bump…/);
});
