import 'dotenv/config';
import './local/preflight.js';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { connectDB, closeDB } from './services/db.js';
import credentialBrokerRoutes from './routes/credentialBrokerRoutes.js';
import { requireInternalRequest, closeInternalRequestAuth } from './services/credentials/InternalRequestAuth.js';
import { createCredentialSession } from './services/credentials/CredentialSessionService.js';
import { proxyProviderRequest } from './services/credentials/ProviderProxy.js';
import { Credential } from './models/Credential.mongoose.js';
import { findModelConfig } from './config/llm_models.js';
import { CredentialService } from './services/credentials/CredentialService.js';
import { isLocalMode } from './local/config.js';
import supabaseBrokerRoutes from './routes/supabaseBrokerRoutes.js';
import searchConsoleBrokerRoutes from './routes/searchConsoleBrokerRoutes.js';
import { resendInternal } from './routes/resendRoutes.js';
import githubBrokerRoutes from './routes/githubBrokerRoutes.js';
import { SupabaseConnection, SupabaseOAuthRequest } from './models/SupabaseConnection.mongoose.js';

const port = Number(process.env.PORT || 3010);
const app = express();
const credentialService = new CredentialService();

app.disable('x-powered-by');
app.get('/healthz', (_req, res) => res.json({ status: 'ok', service: 'credential-broker' }));

// Provider bodies must remain byte-for-byte compatible with OpenAI, Anthropic,
// Ollama, DeepSeek, and Gemini clients, so this route is mounted before JSON parsing.
app.use('/v1/providers/:provider/:adapter', proxyProviderRequest);

app.use(express.json({
  limit: '64kb',
  verify: (req, _res, buffer) => { (req as express.Request).rawBody = Buffer.from(buffer); },
}));

app.use('/api/api-key', credentialBrokerRoutes);
app.use('/internal/supabase', requireInternalRequest, supabaseBrokerRoutes);
app.use('/internal/search-console', requireInternalRequest, searchConsoleBrokerRoutes);
app.use('/internal/resend', requireInternalRequest, resendInternal);
app.use('/internal/github', requireInternalRequest, githubBrokerRoutes);
app.post('/internal/sessions', requireInternalRequest, rateLimit({ windowMs: 60_000, limit: 2_000 }), async (req, res) => {
  const { userId, credentialId, provider, modelId, projectId, requestId } = req.body || {};
  if (![userId, credentialId, provider, modelId, projectId, requestId].every((value) => typeof value === 'string' && value.length > 0)) {
    return res.status(400).json({ error: 'Invalid credential session request', code: 'INVALID_SESSION_REQUEST' });
  }
  const model = findModelConfig(modelId);
  if (!model || !model.requiresUserKey || model.provider !== provider) {
    return res.status(400).json({ error: 'Model and credential provider do not match', code: 'CREDENTIAL_PROVIDER_MISMATCH' });
  }
  try {
    if (!(await credentialService.decryptOwned({ userId, credentialId, provider }))) {
      throw Object.assign(new Error('Credential could not be unlocked'), { code: 'CREDENTIAL_UNLOCK_FAILED' });
    }
  } catch (error: any) {
    const status = Number(error?.statusCode) || 503;
    return res.status(status).json({
      error: status === 404 ? 'Credential not found' : 'Credential could not be unlocked',
      code: error?.code || 'CREDENTIAL_UNLOCK_FAILED',
    });
  }
  const token = createCredentialSession({ sub: userId, credentialId, provider, modelId: model.id, projectId, requestId });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ token, expiresInSeconds: 2700 });
});

app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  void _next;
  const status = Number(error?.statusCode || error?.status) || 500;
  if (status >= 500) console.error('[CredentialBroker] Request failed:', error instanceof Error ? error.message : error);
  const message = status >= 500
    ? 'Credential service unavailable'
    : status === 401
      ? 'Authentication required'
      : error.message;
  res.status(status).json({ error: message, code: error?.code });
});

let server: ReturnType<typeof app.listen> | undefined;
async function start() {
  for (const name of [isLocalMode() ? 'BUMP_LOCAL_CREDENTIAL_KEY' : 'CREDENTIAL_KMS_KEY_NAME', 'CREDENTIAL_BROKER_INTERNAL_SECRET', 'CREDENTIAL_BROKER_SESSION_SECRET']) {
    if (!process.env[name]) throw new Error(`${name} is required`);
  }
  await connectDB();
  await Credential.init();
  await Promise.all([SupabaseConnection.init(), SupabaseOAuthRequest.init()]);
  server = app.listen(port, () => console.log(`[CredentialBroker] Listening on ${port}`));
}

let shutdownPromise: Promise<void> | undefined;
function shutdown() {
  shutdownPromise ||= (async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await Promise.all([closeInternalRequestAuth(), closeDB()]);
  })().catch((error) => {
    console.error('[CredentialBroker] Shutdown failed:', error);
    process.exitCode = 1;
  });
  return shutdownPromise;
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
start().catch((error) => {
  console.error('[CredentialBroker] Fatal startup error:', error);
  process.exit(1);
});
