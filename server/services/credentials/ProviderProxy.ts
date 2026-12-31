import type { Request, Response } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { findModelConfig, type ModelProvider } from '../../config/llm_models.js';
import { CredentialService } from './CredentialService.js';
import { verifyCredentialSession } from './CredentialSessionService.js';
import { isDeterministicLocalProvider } from '../../local/provider.js';
import { sendLocalProviderResponse } from '../../local/provider-http.js';
import { openCodeRequestHeaders } from '../OpenCodeRequestHeaders.js';
import type { CredentialSessionClaims } from './CredentialSessionService.js';

const MAX_PROVIDER_BODY_BYTES = 5 * 1024 * 1024;
const service = new CredentialService();

const TARGETS: Record<string, { provider: ModelProvider; baseUrl: string; auth: 'bearer' | 'x-api-key' | 'google' }> = {
  'openai/responses': { provider: 'openai', baseUrl: 'https://api.openai.com/v1', auth: 'bearer' },
  'opencode/openai': { provider: 'opencode', baseUrl: 'https://opencode.ai/zen/go/v1', auth: 'bearer' },
  'opencode/anthropic': { provider: 'opencode', baseUrl: 'https://opencode.ai/zen/go', auth: 'x-api-key' },
  'ollama/openai': { provider: 'ollama', baseUrl: 'https://ollama.com/v1', auth: 'bearer' },
  'deepseek/openai': { provider: 'deepseek', baseUrl: 'https://api.deepseek.com', auth: 'bearer' },
  'gemini/generative': { provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', auth: 'google' },
};

function sessionToken(req: Request): string {
  const authorization = req.header('authorization') || '';
  if (authorization.startsWith('Bearer ')) return authorization.slice(7).trim();
  return (req.header('x-api-key') || req.header('x-goog-api-key') || '').trim();
}

async function readBody(req: Request): Promise<Buffer | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_PROVIDER_BODY_BYTES) throw Object.assign(new Error('Provider request body is too large'), { statusCode: 413 });
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function forwardHeaders(req: Request, target: (typeof TARGETS)[string], secret: string, claims: CredentialSessionClaims): Headers {
  const headers = new Headers();
  for (const name of ['accept', 'content-type', 'anthropic-version', 'anthropic-beta', 'user-agent']) {
    const value = req.header(name);
    if (value) headers.set(name, value);
  }
  if (target.auth === 'bearer') headers.set('authorization', `Bearer ${secret}`);
  if (target.auth === 'x-api-key') headers.set('x-api-key', secret);
  if (target.auth === 'google') headers.set('x-goog-api-key', secret);
  if (target.provider === 'opencode') {
    // Use authenticated project/owner scope, never a caller-supplied session or
    // the short-lived JWT/request ID. All adapters and auxiliary calls share it.
    for (const [name, value] of Object.entries(openCodeRequestHeaders(claims.projectId, claims.sub))) {
      headers.set(name, value);
    }
  }
  return headers;
}

export async function proxyProviderRequest(req: Request, res: Response) {
  const key = `${req.params.provider}/${req.params.adapter}`;
  const target = TARGETS[key];
  if (!target) return res.status(404).json({ error: 'Provider adapter not found', code: 'PROVIDER_ADAPTER_NOT_FOUND' });
  try {
    const claims = verifyCredentialSession(sessionToken(req));
    if (claims.provider !== target.provider) {
      return res.status(403).json({ error: 'Credential provider mismatch', code: 'CREDENTIAL_PROVIDER_MISMATCH' });
    }
    const secret = await service.decryptOwned({
      userId: claims.sub,
      credentialId: claims.credentialId,
      provider: claims.provider,
    });
    const suffix = req.url.startsWith('/') ? req.url : `/${req.url}`;
    const incomingUrl = new URL(suffix, 'http://credential-broker.local');
    incomingUrl.searchParams.delete('key');
    const upstreamUrl = `${target.baseUrl}${incomingUrl.pathname}${incomingUrl.search}`;
    const body = await readBody(req);
    if (target.provider === 'openai') {
      const model = findModelConfig(claims.modelId);
      let requestModel: unknown;
      try { requestModel = JSON.parse(body?.toString('utf8') ?? '{}')?.model; }
      catch { return res.status(400).json({ error: 'Invalid model request', code: 'INVALID_PROVIDER_REQUEST' }); }
      if (req.method !== 'POST' || incomingUrl.pathname !== '/responses' || model?.provider !== 'openai'
        || !model.requiresUserKey || requestModel !== model.modelString) {
        return res.status(403).json({ error: 'Credential is scoped to the selected OpenAI model', code: 'CREDENTIAL_MODEL_MISMATCH' });
      }
    }
    if (isDeterministicLocalProvider()) {
      return sendLocalProviderResponse(res, key, incomingUrl.pathname, body);
    }
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const upstream = await fetch(upstreamUrl, {
      method: req.method,
      headers: forwardHeaders(req, target, secret, claims),
      body: body ? new Uint8Array(body) : undefined,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60_000)]),
      // Never forward provider credentials to a redirect destination.
      redirect: 'error',
    });
    res.status(upstream.status);
    for (const name of ['content-type', 'cache-control', 'retry-after', 'x-request-id']) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    res.setHeader('Cache-Control', 'no-store');
    if (!upstream.body) return res.end();
    await pipeline(Readable.fromWeb(upstream.body as any), res);
  } catch (error: any) {
    if (res.headersSent) return res.destroy();
    const status = Number(error?.statusCode) || (error?.name === 'JsonWebTokenError' || error?.name === 'TokenExpiredError' ? 401 : 502);
    res.status(status).json({
      error: status === 401 ? 'Credential session is invalid or expired' : 'Provider gateway request failed',
      code: status === 401 ? 'CREDENTIAL_SESSION_INVALID' : 'PROVIDER_GATEWAY_FAILED',
    });
  }
}
