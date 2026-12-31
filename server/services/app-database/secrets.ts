import { createCipheriv, hkdfSync, randomBytes } from "node:crypto";
import { AppProjectSecret } from "../../models/AppProjectSecret.mongoose.js";
import { AppFunctionSecretGrant } from "../../models/AppFunctionSecretGrant.mongoose.js";
import {
  AppDatabaseError,
  databaseConfig,
  databaseConfigured,
} from "./config.js";

function checkedName(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[A-Z][A-Z0-9_]{0,63}$/.test(value) ||
    /^(BUMP_|LOVABLE_)/.test(value)
  )
    throw new AppDatabaseError(
      "Use an uppercase secret name of up to 64 letters, digits or underscores. BUMP_ and LOVABLE_ are reserved.",
    );
  return value;
}
function scope(projectId: string, name?: string) {
  if (!/^[a-f0-9]{24}$/.test(projectId))
    throw new AppDatabaseError("Invalid project identity.");
  return {
    projectId,
    environment: databaseConfig().environment,
    ...(name ? { name } : {}),
  };
}
function metadata(row: any) {
  return {
    name: row.name,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
export async function listProjectSecrets(projectId: string) {
  return {
    secrets: (
      await AppProjectSecret.find(scope(projectId))
        .select("name revision createdAt updatedAt -_id")
        .sort({ name: 1 })
        .lean()
    ).map(metadata),
  };
}
export async function saveProjectSecret(projectId: string, input: unknown) {
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).some(
      (key) => !["name", "value", "expectedRevision"].includes(key),
    )
  )
    throw new AppDatabaseError(
      "Provide a secret name, value and current revision.",
    );
  const request = input as {
    name: unknown;
    value: unknown;
    expectedRevision: unknown;
  };
  const name = checkedName(request.name);
  if (name.startsWith("VITE_") && request.expectedRevision === 0)
    throw new AppDatabaseError("VITE_ names are reserved for public browser configuration. Use a private name for this secret.");
  if (
    typeof request.value !== "string" ||
    !request.value.length ||
    Buffer.byteLength(request.value) > 4096 ||
    /[\0\r\n]/.test(request.value) ||
    !Number.isInteger(request.expectedRevision) ||
    (request.expectedRevision as number) < 0
  )
    throw new AppDatabaseError(
      "Secret values must contain 1–4096 bytes without line breaks; refresh the revision before saving.",
    );
  await AppProjectSecret.init();
  const prior = await AppProjectSecret.findOne(scope(projectId, name)).lean();
  if ((prior?.revision || 0) !== request.expectedRevision)
    throw new AppDatabaseError(
      "Secret changed. Refresh before saving.",
      "APP_DATABASE_SECRET_CHANGED",
      409,
    );
  if (!prior && (await AppProjectSecret.countDocuments(scope(projectId))) >= 20)
    throw new AppDatabaseError(
      "This project has reached its 20-secret limit.",
      "APP_DATABASE_SECRET_QUOTA",
      409,
    );
  const environment = databaseConfig().environment;
  const key = Buffer.from(
    hkdfSync(
      "sha256",
      process.env.BUMP_DATABASE_ROLE_SECRET!,
      Buffer.from(`${environment}:${projectId}`),
      "bump-project-secret-v1",
      32,
    ),
  );
  const iv = randomBytes(12);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(
      Buffer.from(`bump-project-secret-v1:${environment}:${projectId}:${name}`),
    );
    const encrypted = {
      ciphertext: Buffer.concat([
        cipher.update(request.value, "utf8"),
        cipher.final(),
      ]).toString("base64"),
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
    };
    if (!prior) {
      try {
        return metadata(
          await AppProjectSecret.create({
            ...scope(projectId, name),
            revision: 1,
            ...encrypted,
          }),
        );
      } catch (error: any) {
        if (error.code !== 11000) throw error;
      }
    } else {
      const changed = await AppProjectSecret.findOneAndUpdate(
        { ...scope(projectId, name), revision: request.expectedRevision },
        { $set: encrypted, $inc: { revision: 1 } },
        { returnDocument: "after" },
      ).lean();
      if (changed) return metadata(changed);
    }
    throw new AppDatabaseError(
      "Secret changed. Refresh before saving.",
      "APP_DATABASE_SECRET_CHANGED",
      409,
    );
  } finally {
    key.fill(0);
  }
}
export async function deleteProjectSecret(
  projectId: string,
  name: unknown,
  expectedRevision: unknown,
) {
  const checked = checkedName(name);
  if (!Number.isInteger(expectedRevision) || (expectedRevision as number) < 1)
    throw new AppDatabaseError(
      "Refresh the secret revision before deleting it.",
    );
  const removed = await AppProjectSecret.deleteOne({
    ...scope(projectId, checked),
    revision: expectedRevision,
  });
  if (removed.deletedCount !== 1)
    throw new AppDatabaseError(
      "Secret changed. Refresh before deleting it.",
      "APP_DATABASE_SECRET_CHANGED",
      409,
    );
  return { deleted: true, name: checked };
}

export async function purgeProjectSecrets(projectId: string) {
  if (!/^[a-f0-9]{24}$/.test(projectId))
    throw new AppDatabaseError("Invalid project identity.");
  if (!databaseConfigured()) {
    if (await AppProjectSecret.exists({ projectId }))
      throw new AppDatabaseError(
        "Project secret configuration is unavailable; encrypted values still require cleanup.",
        "APP_DATABASE_UNAVAILABLE",
        503,
      );
    return;
  }
  await AppProjectSecret.deleteMany(scope(projectId));
  await AppFunctionSecretGrant.deleteMany(scope(projectId));
}
