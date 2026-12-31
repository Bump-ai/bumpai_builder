import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import type { ModelProvider } from '../../config/llm_models.js';

export interface CredentialSessionClaims extends jwt.JwtPayload {
  sub: string;
  credentialId: string;
  provider: ModelProvider;
  modelId: string;
  projectId: string;
  requestId: string;
}

const ISSUER = 'bumpai-credential-broker';
const AUDIENCE = 'bumpai-provider-gateway';

function sessionSecret(): string {
  const value = process.env.CREDENTIAL_BROKER_SESSION_SECRET?.trim();
  if (!value || value.length < 32) throw new Error('CREDENTIAL_BROKER_SESSION_SECRET must contain at least 32 characters');
  return value;
}

export function createCredentialSession(claims: Omit<CredentialSessionClaims, keyof jwt.JwtPayload>): string {
  return jwt.sign(claims, sessionSecret(), {
    algorithm: 'HS256',
    audience: AUDIENCE,
    issuer: ISSUER,
    expiresIn: '45m',
    jwtid: randomUUID(),
  });
}

export function verifyCredentialSession(token: string): CredentialSessionClaims {
  return jwt.verify(token, sessionSecret(), {
    algorithms: ['HS256'],
    audience: AUDIENCE,
    issuer: ISSUER,
    clockTolerance: 5,
  }) as CredentialSessionClaims;
}

