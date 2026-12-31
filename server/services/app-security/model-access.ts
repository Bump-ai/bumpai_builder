import { findModelConfig, DEFAULT_MODEL_ID, platformModelKeyName } from "../../config/llm_models.js";
import { Credential } from "../../models/Credential.mongoose.js";
import WorkspaceSubscription from "../../models/WorkspaceSubscription.mongoose.js";
import { databaseActor } from "../app-database/service.js";
import ProjectMetadata from "../../models/ProjectMetadata.mongoose.js";
import { checkModelAccess } from "../../../src/lib/builder/model-access.js";
import { normalizeDeepSeekModelId } from "../../../src/lib/builder/platform-models.js";
import { AppDatabaseError } from "../app-database/config.js";
import {
  credentialBrokerEnabled,
  resolveGenerationCredential,
} from "../credentials/CredentialBrokerClient.js";
export function scanModelSelection(model: unknown, key: unknown) {
  if (model !== undefined && typeof model !== "string")
    throw new AppDatabaseError("Select a supported scan model.");
  const modelId = model === undefined ? DEFAULT_MODEL_ID : normalizeDeepSeekModelId(model);
  const config = findModelConfig(modelId);
  if (!config || config.id !== modelId)
    throw new AppDatabaseError(
      "The selected scan model is not supported.",
      "UNSUPPORTED_MODEL",
    );
  if (
    key !== undefined &&
    key !== null &&
    (typeof key !== "string" || !/^[a-f0-9]{24}$/.test(key))
  )
    throw new AppDatabaseError("Select a connected provider key.");
  if (!config.requiresUserKey && key)
    throw new AppDatabaseError(
      "Platform scans use the platform key; do not attach another provider key.",
    );
  return { config, credentialId: typeof key === "string" ? key : undefined };
}
export async function authorizeScanModel(
  projectId: string,
  actor: string,
  model: unknown,
  key: unknown,
) {
  const selection = scanModelSelection(model, key),
    project = await ProjectMetadata.findOne({
      _id: projectId,
      status: { $ne: "deleted" },
    })
      .select("aiProjectId workspaceId")
      .lean();
  if (!project)
    throw new AppDatabaseError(
      "Project not found.",
      "APP_SECURITY_NOT_FOUND",
      404,
    );
  await databaseActor(String(project.aiProjectId), actor);
  const config = selection.config;
  if (config.requiresUserKey) {
    if (!credentialBrokerEnabled())
      throw new AppDatabaseError(
        "Connected-key security reviews need the credential broker.",
        "APP_SECURITY_REVIEWER_UNAVAILABLE",
        503,
      );
    if (
      !selection.credentialId ||
      !(await Credential.exists({
        _id: selection.credentialId,
        userId: actor,
        provider: config.provider,
      }))
    )
      throw new AppDatabaseError(
        "Select your own connected key for this model's provider.",
        "PROVIDER_KEY_REQUIRED",
        403,
      );
    const subscription = project.workspaceId
      ? await WorkspaceSubscription.findOne({
          workspaceId: project.workspaceId,
        })
      : null;
    const access = checkModelAccess({
      modelId: config.id,
      planId: subscription?.planId,
      subscriptionStatus: subscription?.status,
      hasApiKey: true,
      enforcePaidPlan: Boolean(project.workspaceId),
      requirement: {
        provider: config.provider,
        requiresUserKey: true,
        requiresPaidPlan: true,
      },
    });
    if (!access.ok)
      throw new AppDatabaseError(access.message, access.code, 403);
  }
  return selection;
}
export async function scanModelCredential(
  projectId: string,
  actor: string,
  model: unknown,
  key: unknown,
  scanId: string,
) {
  const selection = await authorizeScanModel(projectId, actor, model, key);
  const apiKey = selection.config.requiresUserKey
    ? await resolveGenerationCredential({
        userId: actor,
        credentialId: selection.credentialId,
        model: selection.config,
        projectId,
        requestId: `security-${scanId}`,
      })
    : process.env[platformModelKeyName(selection.config)];
  return { model: selection.config, apiKey };
}
