import { createDecipheriv, hkdfSync } from "node:crypto";
import { AppFunctionSecretGrant } from "../../models/AppFunctionSecretGrant.mongoose.js";
import { AppProjectSecret } from "../../models/AppProjectSecret.mongoose.js";
import { AppFunctionVersion } from "../../models/AppFunction.mongoose.js";
import {
  AppDatabaseError,
  appIdentifier,
  databaseConfig,
} from "../app-database/config.js";

export type SecretGrantRef = { id: string; revision: number };
type Target = {
  projectId: string;
  name: string;
  version: string;
  secretGrant?: SecretGrantRef;
};
function scope(projectId: string) {
  if (!/^[a-f0-9]{24}$/.test(projectId))
    throw new AppDatabaseError("Invalid project identity.");
  return { projectId, environment: databaseConfig().environment };
}
function safe(row: any) {
  return {
    name: row.name,
    version: row.version,
    revision: row.revision,
    active: row.active,
    secrets: row.bindings.map((binding: any) => ({
      name: binding.name,
      revision: binding.revision,
    })),
    updatedAt: row.updatedAt,
  };
}
export async function listFunctionSecretGrants(projectId: string) {
  const current = await AppProjectSecret.find(scope(projectId))
    .select("name revision")
    .lean();
  const rows = await AppFunctionSecretGrant.find(scope(projectId))
    .sort({ updatedAt: -1 })
    .lean();
  return {
    grants: rows.map((row) => ({
      ...safe(row),
      ready:
        row.active &&
        row.bindings.every((binding: any) =>
          current.some(
            (secret) =>
              String(secret._id) === binding.secretId &&
              secret.name === binding.name &&
              secret.revision === binding.revision,
          ),
        ),
    })),
    targets: await AppFunctionVersion.find({ projectId })
      .select("name id hash createdAt -_id")
      .sort({ createdAt: -1 })
      .limit(100)
      .lean(),
  };
}
// Called only by the authenticated project-owner management route. No agent tool invokes this service.
export async function setFunctionSecretGrant(
  projectId: string,
  input: any,
  actor: string,
) {
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).some(
      (key) =>
        ![
          "name",
          "version",
          "secrets",
          "expectedRevision",
          "confirmation",
        ].includes(key),
    )
  )
    throw new AppDatabaseError(
      "Provide a reviewed Function version and selected secret names.",
    );
  const name = appIdentifier(input.name),
    version = input.version;
  if (
    typeof version !== "string" ||
    !/^[a-f0-9-]{36}$/.test(version) ||
    input.confirmation !== version ||
    !Number.isInteger(input.expectedRevision) ||
    input.expectedRevision < 0 ||
    !Array.isArray(input.secrets) ||
    input.secrets.length > 20 ||
    new Set(input.secrets).size !== input.secrets.length ||
    input.secrets.some(
      (value: unknown) =>
        typeof value !== "string" || !/^[A-Z][A-Z0-9_]{0,63}$/.test(value),
    )
  )
    throw new AppDatabaseError(
      "Select up to 20 names and type the exact immutable version to confirm.",
    );
  if (!(await AppFunctionVersion.exists({ projectId, name, id: version })))
    throw new AppDatabaseError(
      "This Function version does not belong to the project.",
      "APP_FUNCTION_SECRET_DENIED",
      403,
    );
  await AppFunctionSecretGrant.init();
  const secrets = await AppProjectSecret.find({
    ...scope(projectId),
    name: { $in: input.secrets },
  })
    .select("name revision")
    .lean();
  if (secrets.length !== input.secrets.length)
    throw new AppDatabaseError(
      "A selected secret is unavailable. Refresh before granting access.",
      "APP_FUNCTION_SECRET_CHANGED",
      409,
    );
  const bindings = secrets.map((row) => ({
    name: row.name,
    secretId: String(row._id),
    revision: row.revision,
  }));
  const identity = { ...scope(projectId), name, version };
  if (input.expectedRevision === 0) {
    try {
      return safe(
        await AppFunctionSecretGrant.create({
          ...identity,
          revision: 1,
          active: bindings.length > 0,
          bindings,
          actor,
        }),
      );
    } catch (error: any) {
      if (error.code !== 11000) throw error;
    }
  } else {
    const changed = await AppFunctionSecretGrant.findOneAndUpdate(
      { ...identity, revision: input.expectedRevision },
      {
        $set: { active: bindings.length > 0, bindings, actor },
        $inc: { revision: 1 },
      },
      { returnDocument: "after" },
    ).lean();
    if (changed) return safe(changed);
  }
  throw new AppDatabaseError(
    "This grant changed. Refresh before saving.",
    "APP_FUNCTION_SECRET_CHANGED",
    409,
  );
}
export async function functionSecretGrant(
  projectId: string,
  name: string,
  version: string,
): Promise<SecretGrantRef | undefined> {
  const grant = await AppFunctionSecretGrant.findOne({
    ...scope(projectId),
    name,
    version,
    active: true,
  }).lean();
  return grant
    ? { id: String(grant._id), revision: grant.revision }
    : undefined;
}
async function checkedGrant(target: Target) {
  if (!target.secretGrant) return null;
  const grant = await AppFunctionSecretGrant.findOne({
    ...scope(target.projectId),
    _id: target.secretGrant.id,
    name: target.name,
    version: target.version,
    revision: target.secretGrant.revision,
    active: true,
  }).lean();
  if (!grant)
    throw new AppDatabaseError(
      "Function secret access was changed or revoked.",
      "APP_FUNCTION_SECRET_REVOKED",
      403,
    );
  const count = await AppProjectSecret.countDocuments({
    ...scope(target.projectId),
    $or: grant.bindings.map((binding: any) => ({
      _id: binding.secretId,
      name: binding.name,
      revision: binding.revision,
    })),
  });
  if (!grant.bindings.length || count !== grant.bindings.length)
    throw new AppDatabaseError(
      "A granted secret was replaced or removed. The owner must review access again.",
      "APP_FUNCTION_SECRET_CHANGED",
      409,
    );
  return grant;
}
export async function assertFunctionSecretGrant(target: Target) {
  await checkedGrant(target);
}
// Plaintext is delivered only to this invocation's selected immutable runtime, never management DTOs.
export async function resolveFunctionSecrets(
  target: Target,
): Promise<Record<string, string>> {
  const grant = await checkedGrant(target);
  if (!grant) return {};
  const result: Record<string, string> = Object.create(null);
  const { environment } = scope(target.projectId);
  const key = Buffer.from(
    hkdfSync(
      "sha256",
      process.env.BUMP_DATABASE_ROLE_SECRET!,
      Buffer.from(`${environment}:${target.projectId}`),
      "bump-project-secret-v1",
      32,
    ),
  );
  try {
    for (const binding of grant.bindings) {
      const row = await AppProjectSecret.findOne({
        ...scope(target.projectId),
        _id: binding.secretId,
        name: binding.name,
        revision: binding.revision,
      })
        .select("+ciphertext +iv +tag")
        .lean();
      if (!row)
        throw new AppDatabaseError(
          "A granted secret changed.",
          "APP_FUNCTION_SECRET_CHANGED",
          409,
        );
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        Buffer.from(row.iv, "base64"),
      );
      decipher.setAAD(
        Buffer.from(
          `bump-project-secret-v1:${environment}:${target.projectId}:${row.name}`,
        ),
      );
      decipher.setAuthTag(Buffer.from(row.tag, "base64"));
      const bytes = Buffer.concat([
        decipher.update(Buffer.from(row.ciphertext, "base64")),
        decipher.final(),
      ]);
      try {
        result[row.name] = bytes.toString("utf8");
      } finally {
        bytes.fill(0);
      }
    }
    await checkedGrant(target);
    return result;
  } finally {
    key.fill(0);
  }
}
export async function assertNoFunctionSecretDisclosure(
  target: Target,
  value: unknown,
) {
  if (!target.secretGrant) return;
  const secrets = await resolveFunctionSecrets(target),
    serialized = JSON.stringify(value ?? null);
  if (
    Object.values(secrets).some(
      (secret) =>
        serialized.includes(secret) ||
        serialized.includes(JSON.stringify(secret).slice(1, -1)),
    )
  )
    throw new AppDatabaseError(
      "Function output or data contains a granted secret and was blocked.",
      "APP_FUNCTION_SECRET_OUTPUT_BLOCKED",
      403,
    );
}
