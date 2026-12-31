import mongoose from 'mongoose';
import { Credential } from '../../models/Credential.mongoose.js';
import type { ModelProvider } from '../../config/llm_models.js';
import { credentialAad, EnvelopeEncryptionService } from './EnvelopeEncryptionService.js';

const PROVIDERS = new Set<ModelProvider>(['gemini', 'openai', 'opencode', 'ollama', 'deepseek']);

function environment(): string {
  return process.env.BUMPAI_ENVIRONMENT?.trim().toLowerCase() || 'local';
}

function validateProvider(provider: unknown): asserts provider is ModelProvider {
  if (typeof provider !== 'string' || !PROVIDERS.has(provider as ModelProvider)) {
    throw Object.assign(new Error('Invalid credential provider'), { statusCode: 400, code: 'INVALID_PROVIDER' });
  }
}

function validateSecret(secret: unknown): asserts secret is string {
  if (typeof secret !== 'string' || secret.trim().length < 8 || secret.length > 8192) {
    throw Object.assign(new Error('API key must be between 8 and 8192 characters'), { statusCode: 400, code: 'INVALID_API_KEY' });
  }
}

function safeLabel(label: unknown, provider: ModelProvider): string {
  const value = typeof label === 'string' ? label.trim() : '';
  if (value.length > 80) throw Object.assign(new Error('Credential label is too long'), { statusCode: 400, code: 'INVALID_LABEL' });
  return value || `${provider.charAt(0).toUpperCase()}${provider.slice(1)} Key`;
}

function mask(secret: string): string {
  const suffix = secret.slice(-4);
  return `••••${suffix}`;
}

export class CredentialService {
  constructor(private readonly encryption = new EnvelopeEncryptionService()) {}

  async list(userId: string) {
    return Credential.find({ userId }).sort({ createdAt: -1 }).lean();
  }

  async create(input: {
    userId: string;
    provider: unknown;
    label?: unknown;
    secret: unknown;
    migratedFromLegacyId?: mongoose.Types.ObjectId;
  }) {
    validateProvider(input.provider);
    validateSecret(input.secret);
    const credentialId = new mongoose.Types.ObjectId();
    const aad = credentialAad({
      environment: environment(),
      userId: input.userId,
      credentialId: credentialId.toString(),
      provider: input.provider,
    });
    const encrypted = await this.encryption.encrypt(input.secret, aad);
    const hasProviderCredential = await Credential.exists({ userId: input.userId, provider: input.provider });
    const document = {
      _id: credentialId,
      userId: input.userId,
      provider: input.provider,
      label: safeLabel(input.label, input.provider),
      maskedKey: mask(input.secret),
      isDefault: !hasProviderCredential,
      schemaVersion: 2 as const,
      migratedFromLegacyId: input.migratedFromLegacyId,
      ...encrypted,
    };
    try {
      return await Credential.create(document);
    } catch (error: any) {
      // Two first-key requests can both observe an empty provider collection.
      // The partial unique index elects one default; the other key is still a
      // valid credential and is retried as non-default.
      if (error?.code === 11000 && !input.migratedFromLegacyId && document.isDefault) {
        return Credential.create({ ...document, isDefault: false });
      }
      throw error;
    }
  }

  async remove(userId: string, credentialId: string) {
    if (!mongoose.isValidObjectId(credentialId)) return false;
    const record = await Credential.findOneAndDelete({ _id: credentialId, userId });
    if (!record) return false;
    if (record.isDefault) {
      const replacement = await Credential.findOne({ userId, provider: record.provider }).sort({ createdAt: -1 });
      if (replacement) {
        await Credential.updateOne({ _id: replacement._id, isDefault: false }, { $set: { isDefault: true } });
      }
    }
    return true;
  }

  async setDefault(userId: string, credentialId: string) {
    if (!mongoose.isValidObjectId(credentialId)) return null;
    const record = await Credential.findOne({ _id: credentialId, userId });
    if (!record) return null;
    await Credential.updateMany({ userId, provider: record.provider, isDefault: true }, { $set: { isDefault: false } });
    record.isDefault = true;
    await record.save();
    return record;
  }

  async decryptOwned(input: { userId: string; credentialId: string; provider: ModelProvider }): Promise<string> {
    if (!mongoose.isValidObjectId(input.credentialId)) {
      throw Object.assign(new Error('Credential not found'), { statusCode: 404, code: 'CREDENTIAL_NOT_FOUND' });
    }
    const record = await Credential.findOne({
      _id: input.credentialId,
      userId: input.userId,
      provider: input.provider,
    }).select('+ciphertext +iv +authTag +wrappedDek +kmsKeyName');
    if (!record) throw Object.assign(new Error('Credential not found'), { statusCode: 404, code: 'CREDENTIAL_NOT_FOUND' });
    const aad = credentialAad({
      environment: environment(),
      userId: input.userId,
      credentialId: record._id.toString(),
      provider: record.provider,
      schemaVersion: record.schemaVersion,
    });
    const plaintext = await this.encryption.decrypt(record, aad);
    Credential.updateOne({ _id: record._id }, { $set: { lastUsedAt: new Date() } }).catch(() => undefined);
    return plaintext;
  }
}
