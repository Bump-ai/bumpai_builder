import { platformOrigin } from "../app-auth/policy.js";
import { AppDatabaseError, appIdentifier, databaseConfigured } from "../app-database/config.js";
import type { SourceRunner } from "../app-database/source.js";
import { AppDatabaseBinding } from "../../models/AppDatabase.mongoose.js";
import { ProjectSupabaseBinding } from "../../models/ProjectSupabaseBinding.mongoose.js";
import { findSupabaseFunctionBackend, requireFunctionBackend } from "./backend.js";
import {
  AppFunction,
  AppFunctionVersion,
} from "../../models/AppFunction.mongoose.js";
const root = "src/integrations/bump-functions",
  marker = "// Bump-managed application functions v1.";
export interface FunctionRequirement {
  name: string;
  auth: "member" | "public";
}
const configSource = (projectId: string) =>
  `${marker}\nexport const functionConfig = ${JSON.stringify({ projectId, origin: platformOrigin() })} as const;\n`;
const clientSource = `${marker}
import { functionConfig } from './config';
export async function invoke<T = unknown>(name: string, input: unknown, id = crypto.randomUUID()): Promise<{id: string; value: T; durationMs: number; replayed: boolean}> {
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(name)) throw new Error('Choose a deployed function name.');
  let token: string | null = null;
  try { token = localStorage.getItem('bump-app-session-' + functionConfig.projectId); } catch {}
  let response: Response;
  try { response = await fetch(functionConfig.origin + '/api/app-functions/' + functionConfig.projectId + '/' + name, {method: 'POST', credentials: 'omit', headers: {'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {})}, body: JSON.stringify({id, input}), signal: AbortSignal.timeout(75000)}); }
  catch { throw Object.assign(new Error('The function response could not be confirmed. Keep the invocation ID when retrying the same action.'), {invocationId: id}); }
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'The function request failed.'), {invocationId: id, code: result.code});
  return result;
}
export const functions = {invoke};
`;
const supabaseClientSource = clientSource
  .replace("id = crypto.randomUUID()):", "id = crypto.randomUUID(), accessToken?: string):")
  .replace(
    "  let token: string | null = null;\n  try { token = localStorage.getItem('bump-app-session-' + functionConfig.projectId); } catch {}",
    "  const token = accessToken;",
  );
export function parseFunctionRequirements(
  input: unknown,
): FunctionRequirement[] {
  if (!Array.isArray(input) || input.length > 20)
    throw new AppDatabaseError(
      "Function requirements must contain up to 20 deployed names.",
    );
  const seen = new Set<string>();
  return input.map((item) => {
    if (
      !item ||
      typeof item !== "object" ||
      Object.keys(item).some((key) => !["name", "auth"].includes(key)) ||
      !["member", "public"].includes(item.auth)
    )
      throw new AppDatabaseError("Invalid function requirements.");
    const name = appIdentifier(item.name);
    if (seen.has(name))
      throw new AppDatabaseError("Function requirements must be distinct.");
    seen.add(name);
    return { name, auth: item.auth };
  });
}
export async function verifyFunctionRequirements(
  projectId: string,
  input: unknown,
) {
  const requirements = parseFunctionRequirements(input);
  const supabase = await findSupabaseFunctionBackend(projectId);
  for (const required of requirements) {
    const fn = await AppFunction.findOne({
      projectId,
      name: required.name,
      status: "active",
    }).lean();
    const version =
      fn?.activeVersion &&
      (await AppFunctionVersion.findOne({
        projectId,
        name: required.name,
        id: fn.activeVersion,
      }).lean());
    if (!version || version.auth !== required.auth || version.backendEpoch !== supabase?.authEpoch)
      throw new AppDatabaseError(
        "Required functions or their authentication contract changed. Update the integration and rebuild.",
        "APP_FUNCTION_REBUILD_REQUIRED",
        409,
      );
  }
  return requirements;
}
export async function materializeFunctions(
  aiProjectId: string,
  projectId: string,
  names: unknown,
  runner: SourceRunner,
) {
  const backend = await requireFunctionBackend(projectId);
  if (
    !Array.isArray(names) ||
    !names.length ||
    names.length > 20 ||
    new Set(names).size !== names.length
  )
    throw new AppDatabaseError("Choose 1–20 distinct deployed function names.");
  const requirements: FunctionRequirement[] = [];
  for (const value of names) {
    const name = appIdentifier(value),
      fn = await AppFunction.findOne({
        projectId,
        name,
        status: "active",
      }).lean(),
      version =
        fn?.activeVersion &&
        (await AppFunctionVersion.findOne({
          projectId,
          name,
          id: fn.activeVersion,
        }).lean());
    if (!version)
      throw new AppDatabaseError(`Deploy and enable ${name} first.`);
    requirements.push({ name, auth: version.auth });
  }
  const paths = new Set(
    (await runner.listFiles(aiProjectId, "src", true)).map((file) =>
      file.replace(/^\.\//, "").replace(/^\/app\//, ""),
    ),
  );
  const files: Record<string, string> = {
    [`${root}/client.ts`]: backend.kind === "supabase" ? supabaseClientSource : clientSource,
    [`${root}/config.ts`]: configSource(projectId),
    [`${root}/schema.json`]:
      JSON.stringify(
        {
          version: 1,
          projectId,
          origin: platformOrigin(),
          functions: requirements,
        },
        null,
        2,
      ) + "\n",
  };
  for (const [file, source] of Object.entries(files))
    if (paths.has(file)) {
      const existing = await runner.readFile(aiProjectId, file);
      if (file.endsWith("schema.json")) {
        try {
          const json = JSON.parse(existing);
          if (json.version !== 1 || json.projectId !== projectId)
            throw new Error();
        } catch {
          throw new AppDatabaseError(
            "Inspect the existing function schema before replacing it.",
          );
        }
      } else if (existing !== source)
        throw new AppDatabaseError(
          "The maintained function integration was modified. Inspect it before upgrading.",
        );
    }
  for (const [file, source] of Object.entries(files))
    await runner.writeFile(aiProjectId, file, source);
  if (backend.kind === "supabase") {
    await ProjectSupabaseBinding.updateOne({ projectId }, { $set: { functionClientEnabled: true } }, { timestamps: false });
  } else {
    await AppDatabaseBinding.updateOne({ projectId }, { $set: { functionClientEnabled: true } });
  }
  return {
    files: Object.keys(files),
    functions: requirements,
    instructions: [
      backend.kind === "supabase"
        ? "Import { functions } from src/integrations/bump-functions/client. Call functions.invoke(name, input, id, session?.access_token), using the maintained Supabase client's auth.getSession() immediately before the call. Member functions require setup_supabase_auth. Never log or persist the token yourself. context.data supports individual CRUD with equality filters; update/delete require filters:{id}, and service inserts into private tables require user_id."
        : "Import { functions } from src/integrations/bump-functions/client. functions.invoke(name,input,id?) returns {id,value,durationMs,replayed}. The native app session is attached automatically. Member functions require setup_app_auth.",
      "Create one UUID per user action. Reuse it only for an unchanged retry of that same action; a failed or uncertain invocation may have committed earlier writes. Show loading, errors and confirmed success; never pretend an unconfirmed response succeeded.",
      "Write server modules in bump/functions/name.mjs and use deploy_app_function with explicit user/service table grants. context.data accepts the maintained database query shape; member calls retain RLS, scheduled/creator tests use only declared service grants. No platform credentials, direct network or package installation is available.",
      "Project secrets require the owner to review and grant selected values to an exact immutable Function version in Data > Manage > Secrets. context.secrets is empty until granted; never request values in chat or put them in source, outputs, logs or records. The agent cannot create secret grants. Changed code or rotated values need a new owner review.",
      "Use manage_app_jobs for durable cron work independent of editor/Vite presence. Finish with build_project; it verifies required function names/auth and the maintained client. Deploy compatible backend changes deliberately; source rollback does not roll back data or deployed functions.",
    ],
  };
}
export async function prepareFunctionBuild(
  aiProjectId: string,
  projectId: string,
  runner: SourceRunner,
  paths: string[],
) {
  if (
    !paths.some(
      (path) =>
        path.replace(/^\.\//, "").replace(/^\/app\//, "") ===
        `${root}/schema.json`,
    )
  ) {
    if (
      databaseConfigured() &&
      (await AppDatabaseBinding.exists({ projectId, functionClientEnabled: true }) ||
        await ProjectSupabaseBinding.exists({ projectId, functionClientEnabled: true }))
    )
      throw new AppDatabaseError(
        "This app’s function integration was removed. Restore it before building.",
        "APP_FUNCTION_REBUILD_REQUIRED",
        409,
      );
    return undefined;
  }
  const source = await runner.readFile(aiProjectId, `${root}/schema.json`);
  if (Buffer.byteLength(source) > 16384)
    throw new AppDatabaseError("Function requirements exceed 16 KB.");
  const schema = JSON.parse(source);
  if (
    schema.version !== 1 ||
    schema.projectId !== projectId ||
    schema.origin !== platformOrigin()
  )
    throw new AppDatabaseError(
      "Function requirements belong to another project or environment.",
    );
  const backend = await findSupabaseFunctionBackend(projectId);
  if (
    (await runner.readFile(aiProjectId, `${root}/client.ts`)) !==
      (backend ? supabaseClientSource : clientSource) ||
    (await runner.readFile(aiProjectId, `${root}/config.ts`)) !==
      configSource(projectId)
  )
    throw new AppDatabaseError(
      "Restore the maintained function client/config before building.",
    );
  return verifyFunctionRequirements(projectId, schema.functions);
}
