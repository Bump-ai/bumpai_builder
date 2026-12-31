import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { root, composeCommand } from "./local-env.mjs";
import {
  readLocalSupabaseEnvironment,
  supabaseEnvironmentPath,
} from "./local-supabase.mjs";

const sqlLiteral = (value) =>
  value === null || value === undefined
    ? "NULL"
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : typeof value === "boolean"
        ? String(value)
        : `'${String(typeof value === "object" ? JSON.stringify(value) : value).replace(/'/g, "''")}'`;

/** SQL originates only in the bounded broker database adapter, never HTTP input. */
export async function localSupabaseDatabaseQuery(
  sql,
  parameters = [],
  readOnly = false,
) {
  if (
    typeof sql !== "string" ||
    sql.length > 128_000 ||
    !Array.isArray(parameters) ||
    parameters.length > 64
  )
    throw new Error("Invalid local database operation.");
  const stat = fs.lstatSync(supabaseEnvironmentPath);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    (process.platform !== "win32" && stat.mode & 0o077)
  )
    throw new Error(
      "Local Supabase requires a private regular environment file.",
    );
  const saved = readLocalSupabaseEnvironment();
  if (saved.BUMP_LOCAL_SUPABASE_URL !== "http://127.0.0.1:54321")
    throw new Error("Only the isolated local Supabase database is supported.");
  const [command, prefix] = composeCommand();
  const stripped = sql.trim().replace(/;\s*$/, "");
  const ddl = /^DO\s+\$bump\$/i.test(stripped);
  if (ddl && (parameters.length || readOnly))
    throw new Error("Invalid local schema operation.");
  const resultQuery = ddl
    ? stripped
    : /^SELECT\b/i.test(stripped)
      ? `SELECT COALESCE(jsonb_agg(to_jsonb(bump_result)), '[]'::jsonb) FROM (${stripped}) bump_result`
      : `WITH bump_result AS (${stripped}) SELECT COALESCE(jsonb_agg(to_jsonb(bump_result)), '[]'::jsonb) FROM bump_result`;
  // PREPARE/EXECUTE uses PostgreSQL's inferred parameter types. Values are sent
  // over stdin, never command-line arguments, environment logs or shell text.
  const prepared = parameters.length
    ? `PREPARE bump_query AS ${resultQuery};\nEXECUTE bump_query(${parameters.map(sqlLiteral).join(",")});`
    : `${resultQuery};`;
  const input = `\\set VERBOSITY sqlstate\nSET standard_conforming_strings=on;\nSET statement_timeout='12s';\nSET lock_timeout='5s';\nBEGIN${readOnly ? " READ ONLY" : ""};\n${prepared}\nCOMMIT;\n`;
  return new Promise((resolve, reject) => {
    const child = spawn(
      command,
      [
        ...prefix,
        "--env-file",
        supabaseEnvironmentPath,
        "-f",
        path.join(root, "compose.supabase.local.yaml"),
        "exec",
        "-T",
        "db",
        "psql",
        "-X",
        "--quiet",
        "--no-align",
        "--tuples-only",
        "--set=ON_ERROR_STOP=1",
        "--username=postgres",
        "--dbname=postgres",
      ],
      {
        cwd: root,
        env: { ...process.env, ...saved },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    let limited = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (Buffer.byteLength(stdout) > 5 * 1024 * 1024) {
        limited = true;
        child.kill("SIGKILL");
      }
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 16_000) stderr += chunk;
    });
    child.on("error", () => {
      clearTimeout(timer);
      reject(
        new Error(
          "The local Supabase database is unavailable. Run npm run local:supabase.",
        ),
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || limited) {
        const sqlState = stderr.match(/ERROR:\s+([A-Z0-9]{5})(?:\s|$)/)?.[1];
        const message =
          sqlState === "23503"
            ? "The selected app user no longer exists."
            : sqlState === "23505"
              ? "A row with these unique values already exists."
              : sqlState === "23502"
                ? "A required value is missing."
                : sqlState === "P0001"
                  ? "The managed schema changed. Refresh Data before continuing."
                  : sqlState === "57014" || sqlState === "55P03"
                    ? "The database is busy. Try again shortly."
                    : limited
                      ? "The database response is too large."
                      : "The local Supabase database could not complete this operation.";
        const error = new Error(message);
        error.code = sqlState || "LOCAL_DATABASE_UNAVAILABLE";
        reject(error);
        return;
      }
      if (ddl) {
        resolve([]);
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim());
        if (!Array.isArray(parsed)) throw new Error();
        resolve(parsed);
      } catch {
        reject(
          new Error(
            "The local Supabase database returned an invalid response.",
          ),
        );
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
