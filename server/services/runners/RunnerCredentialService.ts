import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';

export interface EncryptedRunnerCredential {
  credentialCiphertext: string;
  credentialIv: string;
  credentialTag: string;
  credentialKeyVersion: string;
}

export interface RunnerCredentialContext {
  environment: 'dev' | 'prod';
  runnerId: string;
  leaseVersion: number;
  keyVersion?: string;
}

type KeyResolver = (version: string) => Buffer;

function parseEncryptionKey(encoded: string): Buffer {
  const normalized = encoded.trim();
  const key = /^[a-f\d]{64}$/i.test(normalized)
    ? Buffer.from(normalized, 'hex')
    : Buffer.from(normalized, 'base64');

  if (key.length !== 32) {
    throw new Error('RUNNER_CREDENTIAL_ENCRYPTION_KEY must encode exactly 32 bytes');
  }
  return key;
}

function environmentKeyResolver(version: string): Buffer {
  const currentVersion = process.env.RUNNER_CREDENTIAL_KEY_VERSION || 'v1';
  const encoded = version === currentVersion
    ? process.env.RUNNER_CREDENTIAL_ENCRYPTION_KEY
    : process.env[`RUNNER_CREDENTIAL_ENCRYPTION_KEY_${version.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`];

  if (!encoded) throw new Error(`Runner credential key version ${version} is not configured`);
  return parseEncryptionKey(encoded);
}

function aad(context: RunnerCredentialContext, keyVersion: string): Buffer {
  if (!context.runnerId || !Number.isSafeInteger(context.leaseVersion) || context.leaseVersion < 1) {
    throw new Error('Runner credential context is incomplete');
  }
  return Buffer.from(`${context.environment}:${context.runnerId}:${context.leaseVersion}:${keyVersion}`, 'utf8');
}

export class RunnerCredentialService {
  constructor(private readonly resolveKey: KeyResolver = environmentKeyResolver) {}

  generateCredential(): string {
    return randomBytes(32).toString('base64url');
  }

  deriveGatewayPublicKey(credential: string): string {
    if (credential.length < 32) throw new Error('Runner credential is too short for gateway signing');
    const seed = createHash('sha256')
      .update('bumpai-runner-gateway-ed25519-v1\0', 'utf8')
      .update(credential, 'utf8')
      .digest();
    const privateKey = createPrivateKey({
      key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
      format: 'der',
      type: 'pkcs8'
    });
    return createPublicKey(privateKey as any).export({ format: 'der', type: 'spki' }).toString('base64');
  }

  encrypt(plaintext: string, context: RunnerCredentialContext): EncryptedRunnerCredential {
    if (!plaintext) throw new Error('Runner credential cannot be empty');
    const keyVersion = context.keyVersion || process.env.RUNNER_CREDENTIAL_KEY_VERSION || 'v1';
    const key = this.resolveKey(keyVersion);
    if (key.length !== 32) throw new Error('Runner credential encryption key must be 256 bits');

    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad(context, keyVersion));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);

    return {
      credentialCiphertext: ciphertext.toString('base64'),
      credentialIv: iv.toString('base64'),
      credentialTag: cipher.getAuthTag().toString('base64'),
      credentialKeyVersion: keyVersion
    };
  }

  decrypt(encrypted: EncryptedRunnerCredential, context: RunnerCredentialContext): string {
    try {
      const key = this.resolveKey(encrypted.credentialKeyVersion);
      if (key.length !== 32) throw new Error('invalid key length');
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(encrypted.credentialIv, 'base64')
      );
      decipher.setAAD(aad(context, encrypted.credentialKeyVersion));
      decipher.setAuthTag(Buffer.from(encrypted.credentialTag, 'base64'));
      return Buffer.concat([
        decipher.update(Buffer.from(encrypted.credentialCiphertext, 'base64')),
        decipher.final()
      ]).toString('utf8');
    } catch {
      // Authentication failures deliberately reveal no key, lease, or ciphertext details.
      throw new Error('Runner credential authentication failed');
    }
  }
}
