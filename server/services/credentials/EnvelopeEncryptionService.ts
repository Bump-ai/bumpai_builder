import { KeyManagementServiceClient } from '@google-cloud/kms';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { isLocalMode } from '../../local/config.js';

export interface WrappedDataKey {
  ciphertext: string;
  iv: string;
  authTag: string;
  wrappedDek: string;
  kmsKeyName: string;
}

export interface DataKeyWrapper {
  wrap(plaintext: Buffer, aad: Buffer): Promise<{ ciphertext: Buffer; keyName: string }>;
  unwrap(ciphertext: Buffer, aad: Buffer, keyName: string): Promise<Buffer>;
}

/** Local development uses the same envelope format without contacting Cloud KMS. */
export class LocalDataKeyWrapper implements DataKeyWrapper {
  private readonly key: Buffer;
  private readonly keyName = 'local:development-v1';

  constructor(value = process.env.BUMP_LOCAL_CREDENTIAL_KEY) {
    if (!isLocalMode() || process.env.NODE_ENV === 'production') throw new Error('Local credential wrapping is disabled');
    if (!value || !/^[a-f0-9]{64}$/i.test(value)) throw new Error('BUMP_LOCAL_CREDENTIAL_KEY must be a 32-byte hex key');
    this.key = Buffer.from(value, 'hex');
  }

  async wrap(plaintext: Buffer, aad: Buffer) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return { ciphertext: Buffer.concat([iv, cipher.getAuthTag(), ciphertext]), keyName: this.keyName };
  }

  async unwrap(ciphertext: Buffer, aad: Buffer, keyName: string) {
    if (keyName !== this.keyName || ciphertext.length < 29) throw new Error('Invalid local wrapping key record');
    const decipher = createDecipheriv('aes-256-gcm', this.key, ciphertext.subarray(0, 12));
    decipher.setAuthTag(ciphertext.subarray(12, 28));
    decipher.setAAD(aad);
    return Buffer.concat([decipher.update(ciphertext.subarray(28)), decipher.final()]);
  }
}

export class GoogleKmsDataKeyWrapper implements DataKeyWrapper {
  private readonly client: KeyManagementServiceClient;
  private readonly keyName: string;

  constructor(keyName = process.env.CREDENTIAL_KMS_KEY_NAME?.trim(), client = new KeyManagementServiceClient()) {
    if (!keyName) throw new Error('CREDENTIAL_KMS_KEY_NAME is required');
    this.keyName = keyName;
    this.client = client;
  }

  async wrap(plaintext: Buffer, aad: Buffer): Promise<{ ciphertext: Buffer; keyName: string }> {
    const [result] = await this.client.encrypt({
      name: this.keyName,
      plaintext,
      additionalAuthenticatedData: aad,
    });
    if (!result.ciphertext) throw new Error('Cloud KMS returned no wrapped data key');
    return { ciphertext: Buffer.from(result.ciphertext as Uint8Array), keyName: this.keyName };
  }

  async unwrap(ciphertext: Buffer, aad: Buffer, keyName: string): Promise<Buffer> {
    if (keyName !== this.keyName) throw new Error('Credential references an unexpected KMS key');
    const [result] = await this.client.decrypt({
      name: keyName,
      ciphertext,
      additionalAuthenticatedData: aad,
    });
    if (!result.plaintext) throw new Error('Cloud KMS returned no plaintext data key');
    const kmsPlaintext = result.plaintext as Uint8Array;
    const dataKey = Buffer.from(kmsPlaintext);
    kmsPlaintext.fill(0);
    return dataKey;
  }
}

export function credentialAad(input: {
  environment: string;
  userId: string;
  credentialId: string;
  provider: string;
  schemaVersion?: number;
}): Buffer {
  const values = [
    input.environment.trim().toLowerCase(),
    input.userId,
    input.credentialId,
    input.provider,
    String(input.schemaVersion ?? 2),
  ];
  if (values.some((value) => !value)) throw new Error('Credential authenticated-data fields are required');
  return Buffer.from(values.join('\u001f'), 'utf8');
}

export class EnvelopeEncryptionService {
  constructor(private readonly wrapper: DataKeyWrapper = isLocalMode() ? new LocalDataKeyWrapper() : new GoogleKmsDataKeyWrapper()) {}

  async encrypt(plaintext: string, aad: Buffer): Promise<WrappedDataKey> {
    const dek = randomBytes(32);
    const iv = randomBytes(12);
    try {
      const cipher = createCipheriv('aes-256-gcm', dek, iv);
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const authTag = cipher.getAuthTag();
      const wrapped = await this.wrapper.wrap(dek, aad);
      return {
        ciphertext: ciphertext.toString('base64'),
        iv: iv.toString('base64'),
        authTag: authTag.toString('base64'),
        wrappedDek: wrapped.ciphertext.toString('base64'),
        kmsKeyName: wrapped.keyName,
      };
    } finally {
      dek.fill(0);
    }
  }

  async decrypt(record: WrappedDataKey, aad: Buffer): Promise<string> {
    const dek = await this.wrapper.unwrap(Buffer.from(record.wrappedDek, 'base64'), aad, record.kmsKeyName);
    try {
      if (dek.length !== 32) throw new Error('Invalid credential data key length');
      const decipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(record.iv, 'base64'));
      decipher.setAAD(aad);
      decipher.setAuthTag(Buffer.from(record.authTag, 'base64'));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(record.ciphertext, 'base64')),
        decipher.final(),
      ]);
      try {
        return plaintext.toString('utf8');
      } finally {
        plaintext.fill(0);
      }
    } finally {
      dek.fill(0);
    }
  }
}
