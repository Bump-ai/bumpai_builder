import ProjectMetadata from "../../models/ProjectMetadata.mongoose.js";
import { createHash } from "node:crypto";
import { AppDatabaseBinding } from "../../models/AppDatabase.mongoose.js";
import { AppFunction } from "../../models/AppFunction.mongoose.js";
import { AppAuthSettings } from "../../models/AppAuth.mongoose.js";
import { ProjectSupabaseBinding } from "../../models/ProjectSupabaseBinding.mongoose.js";
import { supabaseBroker } from "../supabase/SupabaseBrokerClient.js";
import { localSupabaseAuthSettings } from "../supabase/ProjectSupabaseService.js";
import type { SupabaseSecurityCatalog } from "../../../src/types/supabase-data.js";
import type { SupabaseAuthConfiguration } from "../../../src/types/supabase.js";
import { createStorage } from "../../local/storage.js";
import { getProjectsBucketName } from "../../utils/runtimeStorageConfig.js";
import { getVerifiedRestoreArtifact } from "../checkpoints/restoreArtifact.js";
import {
  buildSourceBundleFromTar,
  readCachedSourceBundle,
  sourceObjectPaths,
  SOURCE_ARCHIVE_MAX_BYTES,
} from "../sourceBundle.js";
import {
  databaseConfigured,
  AppDatabaseError,
} from "../app-database/config.js";
import { getDatabaseSchema } from "../app-database/schema.js";
import { policyContractHash } from "../app-database/access-tests.js";
import { canonical } from "../app-database/access.js";
import { boundedReviewFiles } from "./analysis.js";
import type { SecurityScanVersion } from "../../../src/types/app-security.js";
export interface SupabaseSecuritySnapshot {
  catalog?: SupabaseSecurityCatalog;
  auth?: Pick<SupabaseAuthConfiguration, "emailEnabled" | "signupEnabled" | "emailConfirmationRequired">;
}

export async function securitySnapshotIdentity(projectId: string, actor: string) {
  const project = await ProjectMetadata.findOne({
    _id: projectId,
    status: { $ne: "deleted" },
  })
    .select(
      "userId workspaceId databaseProvider aiProjectId name description lastCheckpointId checkpointGeneration checkpointChecksum checkpointRestoreStatus hasSuccessfulBuild activeVitePodId runnerStatus",
    )
    .lean();
  if (!project)
    throw new AppDatabaseError(
      "Project not found.",
      "APP_SECURITY_NOT_FOUND",
      404,
    );
  const binding = databaseConfigured()
    ? await AppDatabaseBinding.findOne({ projectId })
        .select("status authEpoch databaseClientEnabled")
        .lean()
    : null;
  const schema =
    binding?.status === "ready"
      ? await getDatabaseSchema(projectId)
      : undefined;
  const external = !binding && await ProjectSupabaseBinding.findOne({ projectId, workspaceId: project.workspaceId })
    .select("projectRef connectionId local").lean();
  let supabase: SupabaseSecuritySnapshot | undefined;
  if (external) {
    const context = { projectId, workspaceId: String(project.workspaceId), userId: actor, projectRef: external.projectRef };
    const [catalog, config] = await Promise.all([
      supabaseBroker<SupabaseSecurityCatalog>("security-catalog", context).catch(() => undefined),
      (external.local ? localSupabaseAuthSettings() : supabaseBroker<SupabaseAuthConfiguration>("auth", context)).catch(() => undefined),
    ]);
    supabase = { catalog, auth: config && {
      emailEnabled: config.emailEnabled,
      signupEnabled: config.signupEnabled,
      emailConfirmationRequired: config.emailConfirmationRequired,
    } };
  } else if (!binding && project.databaseProvider === "supabase") {
    supabase = {};
  }
  const functions = await AppFunction.find({
    projectId,
    status: "active",
    activeVersion: { $exists: true },
  })
    .select("name activeVersion")
    .sort({ name: 1 })
    .lean();
  const auth = await AppAuthSettings.findOne({ projectId })
    .select("methods signupEnabled allowAnonymous accountPolicy configRevision")
    .lean();
  const version: SecurityScanVersion = {
    checkpointId: project.lastCheckpointId || null,
    generation: String(
      project.checkpointGeneration || project.checkpointChecksum || "",
    ),
    schemaRevision: schema?.revision ?? null,
    policyHash: schema ? policyContractHash(schema) : null,
    catalogHash: schema
      ? createHash("sha256")
          .update(
            canonical(
              schema.tables.map((t) => ({
                name: t.name,
                verified: t.verified,
                policies: t.policies,
              })),
            ),
          )
          .digest("hex")
      : supabase
        ? createHash("sha256").update(JSON.stringify({
            provider: "supabase",
            binding: external ? String(external._id) : null,
            grant: external?.connectionId ? String(external.connectionId) : null,
            catalog: supabase.catalog?.fingerprint ?? null,
            auth: supabase.auth ?? null,
          })).digest("hex")
        : null,
    backendEpoch: binding?.authEpoch ?? null,
    authRevision: auth?.configRevision ?? null,
    functions: functions.map((f) => ({
      name: f.name,
      version: f.activeVersion!,
    })),
  };
  return {
    project,
    binding,
    schema,
    supabase,
    version,
    auth: auth
      ? {
          methods: auth.methods,
          signupEnabled: auth.signupEnabled,
          allowAnonymous: auth.allowAnonymous,
          accountPolicy: auth.accountPolicy,
        }
      : undefined,
  };
}
export const sameSecurityVersion = (
  a: SecurityScanVersion,
  b: SecurityScanVersion,
) => canonical(a) === canonical(b);
export async function readSecuritySource(project: any) {
  if (!project.lastCheckpointId && !project.checkpointGeneration)
    throw new AppDatabaseError(
      "Save a build/checkpoint before starting a scan.",
      "APP_SECURITY_SOURCE_REQUIRED",
      409,
    );
  const ai = String(project.aiProjectId),
    checkpoint = project.lastCheckpointId || null;
  const artifact = checkpoint
    ? await getVerifiedRestoreArtifact(project.userId, ai, checkpoint)
    : null;
  const generation =
    artifact?.generation || String(project.checkpointGeneration || "");
  const paths = sourceObjectPaths(project.userId, ai, checkpoint);
  let bundle = await readCachedSourceBundle(paths.bundle, generation);
  if (!bundle) {
    const archive =
      artifact?.file ||
      createStorage().bucket(getProjectsBucketName()).file(paths.archive);
    const [metadata] = await archive.getMetadata();
    if (generation && String(metadata.generation) !== generation)
      throw Error("Source checkpoint generation changed");
    if (
      !Number.isSafeInteger(Number(metadata.size)) ||
      Number(metadata.size) <= 0 ||
      Number(metadata.size) > SOURCE_ARCHIVE_MAX_BYTES
    )
      throw Error("Source archive exceeds scan bounds");
    // Pin the immutable generation even for legacy checkpoints.
    const file = createStorage()
      .bucket(getProjectsBucketName())
      .file(archive.name, { generation: metadata.generation });
    bundle = await buildSourceBundleFromTar(
      file.createReadStream(),
      ai,
      checkpoint,
      generation,
    );
  }
  if (
    bundle.projectId !== ai ||
    bundle.checkpointId !== checkpoint ||
    bundle.generation !== generation
  )
    throw Error("Source snapshot identity mismatch");
  const bounded = boundedReviewFiles(bundle.files);
  return {
    ...bounded,
    incomplete:
      bundle.truncated ||
      bundle.omittedFileCount > 0 ||
      bounded.omitted.length > 0,
  };
}
