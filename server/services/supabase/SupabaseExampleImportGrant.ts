import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { ProjectSupabaseBinding } from '../../models/ProjectSupabaseBinding.mongoose.js';
import { SupabaseExampleImportGrant } from '../../models/SupabaseExampleImportGrant.mongoose.js';
import { checkProjectAccess } from '../../utils/workspaceUtils.js';
import { isLocalMode } from '../../local/config.js';
import { dataBinding } from './SupabaseDataSource.js';
import { SupabaseError } from './policy.js';
import { SUPABASE_EXAMPLE_BYTES_PER_REQUEST, SUPABASE_EXAMPLE_ROWS_PER_REQUEST, supabaseExampleImportDigest, type SupabaseExampleImportCapability, type SupabaseExampleImportInput, type SupabaseExampleImportResult } from './SupabaseExampleImport.js';

const denied = () => new SupabaseError('Copying examples requires the active Data setup request and a project owner or workspace admin. Start Data setup again to authorize a new import.', 'SUPABASE_EXAMPLE_IMPORT_NOT_AUTHORIZED', 403);
const fingerprint = (binding: any) => dataBinding({ projectRef: binding.projectRef, url: binding.projectUrl, publishableKey: binding.publishableKey }).bindingFingerprint;

/** Called only from an accepted wizard request, never from model-supplied arguments. */
export async function authorizeSupabaseExampleImport(aiProjectId: string, userId: string | undefined, requestId: string): Promise<SupabaseExampleImportCapability> {
  if (!/^[a-f0-9]{24}$/.test(aiProjectId) || !userId || !/^[a-zA-Z0-9_-]{1,160}$/.test(requestId)) throw denied();
  const project = await ProjectMetadata.findOne({ aiProjectId, status: { $ne: 'deleted' } });
  if (!project) throw denied();
  const access = await checkProjectAccess(project, userId);
  if (!access.hasAccess || !['owner', 'admin'].includes(access.role)) throw denied();
  const binding = await ProjectSupabaseBinding.findOne({ projectId: project._id, workspaceId: project.workspaceId }).select('+publishableKey');
  if (!binding || (binding.local && !isLocalMode())) throw denied();
  const grant = await SupabaseExampleImportGrant.create({ requestId, projectId: project._id, aiProjectId,
    workspaceId: project.workspaceId, userId, bindingId: binding._id, bindingFingerprint: fingerprint(binding),
    expiresAt: new Date(Date.now() + 30 * 60_000) });
  return { grantId: String(grant._id), requestId };
}

export async function closeSupabaseExampleImport(capability: SupabaseExampleImportCapability): Promise<void> {
  await SupabaseExampleImportGrant.updateOne({ _id: capability.grantId, requestId: capability.requestId, closedAt: { $exists: false } }, { $set: { closedAt: new Date() } });
}

export interface SupabaseExampleGrantContext { projectId: string; workspaceId: string; userId: string }
function scope(context: SupabaseExampleGrantContext, binding: any, value: unknown) {
  const capability = value as SupabaseExampleImportCapability | null;
  if (!capability || typeof capability !== 'object' || Array.isArray(capability) || Object.keys(capability).length !== 2 ||
      !/^[a-f0-9]{24}$/.test(capability.grantId) || typeof capability.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(capability.requestId)) throw denied();
  return { _id: capability.grantId, requestId: capability.requestId, projectId: context.projectId, workspaceId: context.workspaceId,
    userId: context.userId, bindingId: binding._id, bindingFingerprint: fingerprint(binding), closedAt: { $exists: false }, expiresAt: { $gt: new Date() } };
}

export async function assertSupabaseExampleGrantActive(context: SupabaseExampleGrantContext, binding: any, capability: unknown): Promise<void> {
  if (!await SupabaseExampleImportGrant.exists(scope(context, binding, capability))) throw denied();
}

/** Durable reservations bound the whole request, including retries and concurrent tool calls. */
export async function reserveSupabaseExampleImport(context: SupabaseExampleGrantContext, binding: any, capability: unknown, input: SupabaseExampleImportInput): Promise<{ digest: string; previous?: SupabaseExampleImportResult }> {
  const filter = scope(context, binding, capability);
  const digest = supabaseExampleImportDigest(input);
  const rows = input.rows.length;
  const bytes = Buffer.byteLength(JSON.stringify(input));
  const previous = async () => {
    const grant = await SupabaseExampleImportGrant.findOne({ ...filter, 'operations.digest': digest }).lean();
    const operation = grant?.operations.find((item: any) => item.digest === digest);
    if (!operation) return null;
    return operation.complete ? { digest, previous: { inserted: operation.inserted, skipped: operation.skipped } } : { digest };
  };
  const retried = await previous();
  if (retried) return retried;
  const reserved = await SupabaseExampleImportGrant.findOneAndUpdate({ ...filter, 'operations.digest': { $ne: digest },
    usedRows: { $lte: SUPABASE_EXAMPLE_ROWS_PER_REQUEST - rows }, usedBytes: { $lte: SUPABASE_EXAMPLE_BYTES_PER_REQUEST - bytes } }, {
    $inc: { usedRows: rows, usedBytes: bytes }, $push: { operations: { digest, rows, bytes, complete: false } },
  }, { returnDocument: 'after' });
  if (reserved) return { digest };
  const raced = await previous();
  if (raced) return raced;
  await assertSupabaseExampleGrantActive(context, binding, capability);
  throw new SupabaseError('This setup request can copy at most 100 public examples and 64 KB. Existing records are unchanged. Start another setup only if you want to copy additional examples.', 'SUPABASE_EXAMPLE_IMPORT_LIMIT', 409);
}

export async function finishSupabaseExampleImport(capability: SupabaseExampleImportCapability, digest: string, result: SupabaseExampleImportResult): Promise<void> {
  await SupabaseExampleImportGrant.updateOne({ _id: capability.grantId, requestId: capability.requestId, operations: { $elemMatch: { digest, complete: false } } }, {
    $set: { 'operations.$.complete': true, 'operations.$.inserted': result.inserted, 'operations.$.skipped': result.skipped },
  });
}
