import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  scrypt as scryptCallback,
} from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { databaseConfig, AppDatabaseError } from "./config.js";
const deriveKey = (passphrase: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scryptCallback(
      passphrase,
      salt,
      32,
      { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
const aad = (projectId: string) =>
  Buffer.from(
    `bump-portability-key-v1:${databaseConfig().environment}:${projectId}`,
  );
function wrappingKey(projectId: string) {
  return Buffer.from(
    hkdfSync(
      "sha256",
      process.env.BUMP_DATABASE_ROLE_SECRET!,
      projectId,
      "bump-portability-wrap-v1",
      32,
    ),
  );
}
export async function preparePortability(
  projectId: string,
  passphrase: unknown,
) {
  if (
    typeof passphrase !== "string" ||
    passphrase.length < 16 ||
    passphrase.length > 256
  )
    throw new AppDatabaseError(
      "Choose a separate export passphrase of 16–256 characters. Keep it outside chat and source code.",
    );
  const salt = randomBytes(16),
    iv = randomBytes(12),
    key = await deriveKey(passphrase, salt);
  const cipher = createCipheriv("aes-256-gcm", wrappingKey(projectId), iv);
  cipher.setAAD(aad(projectId));
  try {
    return {
      salt: salt.toString("base64"),
      wrapped: Buffer.concat([
        iv,
        cipher.update(key),
        cipher.final(),
        cipher.getAuthTag(),
      ]).toString("base64"),
    };
  } finally {
    key.fill(0);
  }
}
export async function encryptPortability(
  projectId: string,
  source: string,
  destination: string,
  settings: { salt: string; wrapped: string },
) {
  const wrapped = Buffer.from(settings.wrapped, "base64"),
    unwrap = createDecipheriv(
      "aes-256-gcm",
      wrappingKey(projectId),
      wrapped.subarray(0, 12),
    );
  unwrap.setAAD(aad(projectId));
  unwrap.setAuthTag(wrapped.subarray(-16));
  const key = Buffer.concat([
      unwrap.update(wrapped.subarray(12, -16)),
      unwrap.final(),
    ]),
    iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, iv);
  const header = {
    version: 1,
    cipher: "aes-256-gcm",
    kdf: "scrypt",
    N: 16384,
    r: 8,
    p: 1,
    salt: settings.salt,
    iv: iv.toString("base64"),
    contents: "bump-jsonl-v2+gzip",
    includes:
      "application schema/records and native account/settings documents; includes password hashes and provider IDs",
    excludes:
      "sessions, recovery grants, source, function artifacts, jobs, project secrets and object storage",
  };
  const prefix = Buffer.from("BUMPDB1\n" + JSON.stringify(header) + "\n");
  cipher.setAAD(prefix);
  const handle = await open(destination, "wx", 0o600);
  try {
    await handle.write(prefix);
    await pipeline(
      createReadStream(source),
      cipher,
      createWriteStream(destination, {
        fd: handle.fd,
        autoClose: false,
        start: prefix.length,
      }),
      {signal:AbortSignal.timeout(120_000)},
    );
    await handle.write(cipher.getAuthTag(), 0, 16, (await handle.stat()).size);
  } finally {
    key.fill(0);
    await handle.close();
  }
}
