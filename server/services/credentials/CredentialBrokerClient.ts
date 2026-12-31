import { signInternalRequest } from './InternalRequestAuth.js';
import type { ModelConfig } from '../../config/llm_models.js';

export interface BrokerSessionRequest {
  userId: string;
  credentialId: string;
  model: ModelConfig;
  projectId: string;
  requestId: string;
}

function brokerBaseUrl(): string {
  const value = process.env.CREDENTIAL_BROKER_INTERNAL_URL?.trim();
  if (!value) throw new Error('CREDENTIAL_BROKER_INTERNAL_URL is required');
  return value.replace(/\/$/, '');
}

export function credentialBrokerEnabled(): boolean {
  return process.env.CREDENTIAL_BROKER_ENABLED === 'true';
}

export async function createCredentialBrokerSession(input: BrokerSessionRequest): Promise<string> {
  if (!credentialBrokerEnabled()) throw new Error('Credential broker is disabled');
  const path = '/internal/sessions';
  const body = Buffer.from(JSON.stringify({
    userId: input.userId,
    credentialId: input.credentialId,
    provider: input.model.provider,
    modelId: input.model.id,
    projectId: input.projectId,
    requestId: input.requestId,
  }));
  const response = await fetch(`${brokerBaseUrl()}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...signInternalRequest({ method: 'POST', path, body }),
    },
    body,
    signal: AbortSignal.timeout(5_000),
  });
  const payload = await response.json().catch(() => ({})) as { token?: unknown; error?: unknown; code?: unknown };
  if (!response.ok || typeof payload.token !== 'string') {
    const error = new Error(typeof payload.error === 'string' ? payload.error : 'Credential broker session could not be created');
    Object.assign(error, { statusCode: response.status, code: payload.code || 'CREDENTIAL_BROKER_ERROR' });
    throw error;
  }
  return payload.token;
}

export function providerBrokerRoute(model: ModelConfig): { baseUrl: string; anthropicApiUrl?: string } | null {
  if (!credentialBrokerEnabled() || !model.requiresUserKey) return null;
  const base = brokerBaseUrl();
  if (model.provider === 'openai') return { baseUrl: `${base}/v1/providers/openai/responses` };
  if (model.provider === 'opencode' && model.protocol === 'messages') {
    return { baseUrl: base, anthropicApiUrl: `${base}/v1/providers/opencode/anthropic` };
  }
  if (model.provider === 'opencode') return { baseUrl: `${base}/v1/providers/opencode/openai` };
  if (model.provider === 'ollama') return { baseUrl: `${base}/v1/providers/ollama/openai` };
  if (model.provider === 'deepseek') return { baseUrl: `${base}/v1/providers/deepseek/openai` };
  if (model.provider === 'gemini') return { baseUrl: `${base}/v1/providers/gemini/generative` };
  return null;
}

export async function resolveGenerationCredential(input: {
  userId: string;
  credentialId?: unknown;
  legacyApiKey?: unknown;
  model: ModelConfig;
  projectId: string;
  requestId: string;
}): Promise<string | undefined> {
  if (!input.model.requiresUserKey) return undefined;
  if (credentialBrokerEnabled()) {
    if (typeof input.credentialId !== 'string' || !input.credentialId) {
      throw Object.assign(new Error('Select a stored API key for this model.'), { code: 'API_KEY_REQUIRED', statusCode: 400 });
    }
    return createCredentialBrokerSession({
      userId: input.userId,
      credentialId: input.credentialId,
      model: input.model,
      projectId: input.projectId,
      requestId: input.requestId,
    });
  }
  if (typeof input.legacyApiKey === 'string' && input.legacyApiKey.trim()) return input.legacyApiKey;
  throw Object.assign(new Error('Select a stored API key for this model.'), { code: 'API_KEY_REQUIRED', statusCode: 400 });
}
