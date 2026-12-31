#!/usr/bin/env node
// Read-only Vite protocol probe. Never prints or saves WebSocket token values.
import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';

const tokenFromClient = source => source.match(/\bconst wsToken\s*=\s*["']([^"']+)["']/)?.[1];
const log = (event, fields = {}) => console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
const safePath = value => typeof value === 'string' ? value.split(/[?#]/)[0] : undefined;

async function connectProbe(base, token, seconds, negative = false, pingInterval = 30_000) {
  const target = new URL('/', base);
  target.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  target.searchParams.set('token', negative ? `${token}-invalid-control` : token);
  return new Promise(resolve => {
    let finished = false;
    let connected = false;
    let pong = false;
    let finalPong = false;
    let heartbeatTimer;
    let finalPingTimer;
    let progressTimer;
    let updates = 0;
    let upgradeStatus;
    const started = Date.now();
    const ws = new WebSocket(target, 'vite-hmr', {
      origin: base.origin,
      handshakeTimeout: 10_000,
      headers: { 'User-Agent': 'BumpAI-Vite-HMR-Diagnostic/1.0' },
    });
    const finish = outcome => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      clearInterval(heartbeatTimer);
      clearInterval(progressTimer);
      clearTimeout(finalPingTimer);
      ws.terminate();
      resolve({ ...outcome, connected, pong, finalPong, updates, upgradeStatus, elapsedMs: Date.now() - started });
    };
    let deadline = setTimeout(() => finish({ ok: !negative && connected && pong, reason: 'observation_complete' }), (seconds + 10) * 1000);
    ws.on('upgrade', response => {
      upgradeStatus = response.statusCode;
      const socket = response.socket;
      log(negative ? 'invalid_token_upgrade' : 'upgrade', {
        status: response.statusCode, httpVersion: response.httpVersion,
        tlsAuthorized: socket?.encrypted ? socket.authorized : undefined,
        tlsProtocol: socket?.getProtocol?.(), server: response.headers.server,
      });
    });
    ws.on('open', () => {
      if (negative) { finish({ ok: false, reason: 'invalid_token_was_accepted' }); return; }
      log('open', { protocol: ws.protocol, extensions: ws.extensions || null });
      ws.send(JSON.stringify({ type: 'ping' })); // Vite client's normal keepalive.
      ws.ping('bump-hmr-probe'); // RFC 6455 ping verifies a return path.
      if (pingInterval > 0) heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping' }));
      }, pingInterval);
      progressTimer = setInterval(() => log('observation_progress', { elapsedMs: Date.now() - started, updates }), 60_000);
      finalPingTimer = setTimeout(() => {
        if (ws.readyState === WebSocket.OPEN) ws.ping('bump-hmr-probe-final');
      }, Math.max(seconds * 1000 - 5000, seconds * 500));
      clearTimeout(deadline);
      deadline = setTimeout(() => finish({ ok: connected && pong && finalPong, reason: 'observation_complete' }), seconds * 1000);
    });
    ws.on('pong', payload => {
      if (payload.toString() === 'bump-hmr-probe-final') {
        finalPong = true;
        log('final_pong', { elapsedMs: Date.now() - started });
        return;
      }
      if (payload.toString() !== 'bump-hmr-probe') return;
      pong = true;
      log('pong', { roundTripMs: Date.now() - started });
    });
    ws.on('message', bytes => {
      let payload;
      try { payload = JSON.parse(bytes.toString()); } catch { log('non_json_frame'); return; }
      if (payload.type === 'connected') {
        connected = true;
        log('vite_connected');
      } else if (payload.type === 'update') {
        updates++;
        log('hmr_update', { updates: (payload.updates || []).map(update => ({ type: update.type, path: safePath(update.path), acceptedPath: safePath(update.acceptedPath) })) });
      } else if (payload.type === 'full-reload') {
        log('vite_full_reload', { path: safePath(payload.path) });
      } else {
        // Error stacks and custom event payloads can contain application data.
        log('vite_frame', { type: payload.type });
      }
    });
    ws.on('unexpected-response', (_request, response) => {
      response.resume();
      upgradeStatus = response.statusCode;
      log(negative ? 'invalid_token_rejected' : 'upgrade_rejected', { status: response.statusCode });
      finish({ ok: negative && [400, 401, 403].includes(response.statusCode), reason: 'http_response' });
    });
    ws.on('error', error => {
      if (finished) return;
      // Do not emit error.message: some libraries put the credential URL in it.
      log(negative ? 'invalid_token_transport_error' : 'transport_error', { code: error.code || 'WEBSOCKET_ERROR' });
      finish({ ok: false, reason: 'transport_error' });
    });
    ws.on('close', code => {
      if (!finished) {
        log('unexpected_close', { code });
        finish({ ok: false, reason: 'early_close' });
      }
    });
  });
}

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: {
    url: { type: 'string' }, duration: { type: 'string', default: '30' },
    'client-file': { type: 'string' }, 'invalid-token-control': { type: 'boolean', default: false },
    'idle-control': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  } });
  if (values.help) {
    console.log('node scripts/diagnose-vite-hmr.mjs --url https://runner-NAME.devrunner.example.com --duration 60 [--client-file PATH] [--invalid-token-control] [--idle-control]');
    return 0;
  }
  let base;
  try { base = new URL(values.url); } catch { throw new Error('Supply --url with the runner HTTP(S) origin.'); }
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || !['', '/'].includes(base.pathname)) throw new Error('--url must be an HTTP(S) origin without credentials, query or path.');
  base.hash = '';
  const seconds = Number(values.duration);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 900) throw new Error('--duration must be 1–900 seconds.');
  const response = await fetch(new URL('/@vite/client', base), { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Vite client request returned HTTP ${response.status}.`);
  const source = await response.text();
  const token = tokenFromClient(source);
  if (!token) throw new Error('The response did not contain a served Vite client token. Is the runner active?');
  log('client_loaded', { origin: base.origin, cacheControl: response.headers.get('cache-control'), edgeCache: response.headers.get('cf-cache-status') });
  const pingInterval = values['idle-control'] ? 0 : Number(source.match(/\bconst hmrTimeout\s*=\s*(\d+)/)?.[1] ?? 30_000);
  if (!Number.isSafeInteger(pingInterval) || pingInterval < 0 || pingInterval > 2_147_483_647) throw new Error('Invalid served Vite heartbeat interval.');
  log('keepalive_mode', { mode: values['idle-control'] ? 'idle_control' : 'vite_client', pingIntervalMs: pingInterval });
  if (values['client-file']) {
    const downloaded = await readFile(values['client-file'], 'utf8');
    log('downloaded_client', {
      sha256: createHash('sha256').update(downloaded).digest('hex'),
      containsViteHmrProtocol: downloaded.includes('"vite-hmr"'),
      tokenMatchesFreshClient: tokenFromClient(downloaded) === token,
    });
  }
  if (values['invalid-token-control']) {
    const negative = await connectProbe(base, token, 1, true);
    log('invalid_token_control_result', negative);
    if (!negative.ok) return 1;
  }
  const result = await connectProbe(base, token, seconds, false, pingInterval);
  log('result', result);
  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = await main(); }
  catch (error) { log('probe_failed', { reason: error?.cause?.code || 'CONFIG_OR_CLIENT_REQUEST_FAILED' }); process.exitCode = 1; }
}
