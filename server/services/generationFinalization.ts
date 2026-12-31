import { isShopifyTool } from '../../src/lib/builder/shopify.js';

export const MAX_FINAL_REPAIR_PASSES = 10;
// A repair can consume an agent, action, and finalizer step. Keep a fourth
// step per pass plus completion headroom. A separate controller caps actual build calls at ten.
export const FINALIZATION_RESERVE_STEPS = MAX_FINAL_REPAIR_PASSES * 4 + 8;
export const GENERATION_RECURSION_LIMIT = 320;

const NON_MUTATING_TOOLS = new Set([
  'get_website_import', 'read_imported_page', 'request_import_pages', 'inspect_preview',
  // Connector operations affect provider state, never the generated app source.
  "list_connections",
  "list_app_connectors",
  "get_connection_configuration",
  "call_gateway_connection",
  "enable_stripe",
  "recommend_payment_provider",
  "stripe_list_catalog",
  "stripe_get_account_info",
  "stripe_api_search",
  "stripe_api_details",
  "stripe_api_read",
  "stripe_implementation_planner",
  "stripe_create_product",
  "stripe_batch_create_products",
  "stripe_create_price",
  "stripe_check_go_live",
  "stripe_edit_webhook",
  "setup_stripe_checkout",
  "get_project_traffic",
  "publish_current_project",
  "resume_approved_action",
  "read_file",
  "list_files",
  "get_context",
  "get_tasks",
  "get_task",
  "get_supabase_schema",
  "create_tasks",
  "add_task",
  "next_task",
  "update_task",
  "remove_task",
  "move_task",
  "remove_all_tasks",
  "prepare_app_images",
  "get_app_database_schema",
  "get_app_database_capabilities",
  "test_app_database_access",
  "plan_app_database_access",
  "query_app_database",
  "verify_app_backend",
  "mutate_app_database",
  "manage_app_users",
  "configure_app_auth",
  "get_app_functions",
  "invoke_app_function",
  "manage_app_functions",
  "manage_app_jobs",
  "inspect_app_backend_usage",
  "get_app_backend_logs",
  "manage_app_database",
  "scan_app_security",
  "get_app_security_findings",
  "manage_app_security_finding",
]);

/** Unknown tools and shell commands can write, even when they fail midway. */
export function mutatesProjectSource(name: string, args?: unknown): boolean {
  if (name === "setup_app_database" && args && typeof args === "object" && "provisionOnly" in args && args.provisionOnly === true) return false;
  return name !== "build_project" && !isShopifyTool(name) && !NON_MUTATING_TOOLS.has(name);
}

/** Classify file-tool writes from their structured path, never from model text. */
export function appSourceWriteKind(
  name: string,
  args: unknown,
): "component" | "source" | null {
  if (!["create_file", "replace_in_file", "append_to_file"].includes(name))
    return null;
  if (
    !args ||
    typeof args !== "object" ||
    !("path" in args) ||
    typeof args.path !== "string"
  )
    return null;
  let filePath = args.path.replaceAll("\\", "/");
  while (filePath.startsWith("./")) filePath = filePath.slice(2);
  if (!filePath.startsWith("src/")) return null;
  if (filePath.endsWith(".tsx") || filePath.endsWith(".jsx"))
    return "component";
  if ([".ts", ".js", ".css"].some((extension) => filePath.endsWith(extension)))
    return "source";
  return null;
}

/** Only server-recorded build/edit activity proves this is a repair, never prose in a prompt. */
export function hasPriorAppContentEvidence(history: readonly {role: string; edits?: readonly {path: string}[]}[]): boolean {
  return history.some(message => message.role === 'build' ||
    message.edits?.some(edit => appSourceWriteKind('create_file', {path: edit.path}) === 'component'));
}

export interface FinalVerificationState {
  sourceRevision: number;
  verifiedSourceRevision: number | null;
  buildDetected: boolean;
  lastBuildRevision: number | null;
  lastBuildFailure: string | null;
  finalizing: boolean;
  repairPasses: number;
}

export interface VerificationMetadata {
  sourceRevision: number;
  verifiedSourceRevision: number | null;
  buildDetected: boolean;
  buildSucceeded: boolean;
}

export function initialFinalVerificationState(): FinalVerificationState {
  return {
    sourceRevision: 0,
    verifiedSourceRevision: null,
    buildDetected: false,
    lastBuildRevision: null,
    lastBuildFailure: null,
    finalizing: false,
    repairPasses: 0,
  };
}

export function needsFinalVerification(state: FinalVerificationState): boolean {
  return (
    (state.sourceRevision > 0 || state.buildDetected) &&
    state.verifiedSourceRevision !== state.sourceRevision
  );
}

export function verificationMetadata(
  state: FinalVerificationState,
): VerificationMetadata {
  return {
    sourceRevision: state.sourceRevision,
    verifiedSourceRevision: state.verifiedSourceRevision,
    buildDetected: state.buildDetected,
    buildSucceeded:
      state.buildDetected &&
      state.verifiedSourceRevision === state.sourceRevision,
  };
}

/** A failed final model reply must not discard a build of the current source. */
export function hasVerifiedCurrentBuild(
  metadata: Partial<VerificationMetadata> | null | undefined,
): boolean {
  return (
    metadata?.buildDetected === true &&
    metadata.buildSucceeded === true &&
    typeof metadata.sourceRevision === "number" &&
    metadata.verifiedSourceRevision === metadata.sourceRevision
  );
}

/** A conversational turn must not checkpoint or publish an app preview. */
export function attemptedAppBuild(
  metadata: Partial<VerificationMetadata> | null | undefined,
): boolean {
  return (
    metadata?.buildDetected === true || (metadata?.sourceRevision ?? 0) > 0
  );
}

export function shouldCheckpointAfterRequest(
  _wasAborted: boolean,
  _requestSucceeded: boolean,
  metadata: Partial<VerificationMetadata> | null | undefined,
): boolean {
  return attemptedAppBuild(metadata);
}

export function recordSourceMutation(state: FinalVerificationState): void {
  state.sourceRevision += 1;
}

export function recordBuildResult(
  state: FinalVerificationState,
  failure: string | null,
): void {
  state.buildDetected = true;
  state.lastBuildRevision = state.sourceRevision;
  state.lastBuildFailure = failure;
  state.verifiedSourceRevision = failure ? null : state.sourceRevision;
}

export function beginFinalRepair(
  state: FinalVerificationState,
  remainingSteps: number,
): void {
  if (state.repairPasses >= MAX_FINAL_REPAIR_PASSES || remainingSteps < 6) {
    throw new Error(
      `The latest changes could not be verified within the remaining generation budget. ` +
        `Ask Bump to continue fixing the reported issue.\n\n${state.lastBuildFailure || "Final build verification is still required."}`,
    );
  }
  // The canonical controller records actual failed build calls. Feedback,
  // file edits and rejected unchanged builds must not consume an attempt.
}

export function finalizationInstruction(
  state: FinalVerificationState,
  remainingSteps: number,
): string {
  const budget = `There are ${remainingSteps} graph steps remaining in this request; a model response and its tool batch each consume a step.`;
  if (state.finalizing && !needsFinalVerification(state)) {
    return `${budget} The current source passed the verification selected by build_project. Report only the checks its result confirms. Give a concise completion report now. Do not request tools or make further changes.`;
  }
  return [
    budget,
    "Reserve the remaining work for completing and verifying the requested app. Do not add optional features, redesigns, decorative images, or task-management churn.",
    state.finalizing
      ? `Final repair pass ${state.repairPasses} of ${MAX_FINAL_REPAIR_PASSES}: fix only the reported verification failures and their direct dependencies.`
      : "Finish necessary source edits, run prepare_project_images if image references or assets changed, then build_project. Verification must follow the final source or asset change.",
    "For an image failure, inspect the exact source reference and intended subject or variant. Use import_remote_image only with a verified source for that same asset, then use its returned local URL. Never guess URLs, substitute unrelated imagery, hide the error, or weaken a check.",
    "Do not repeat a failed build without a source or asset change. If the required source cannot be established, state the unresolved asset honestly.",
    state.lastBuildFailure
      ? `Last verification failure:\n${state.lastBuildFailure}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
