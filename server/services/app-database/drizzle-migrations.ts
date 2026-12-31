import { withProjectTransaction } from "./postgres.js";
import type { SourceRunner } from "./source.js";

const directory = "drizzle/migrations";
const journalPath = `${directory}/meta/_journal.json`;
const marker = "-- Bump-managed PostgreSQL migration.";

/**
 * Export committed managed DDL. The provisioned database still owns access
 * checks and application of migrations. This file sync executes no SQL.
 */
export async function materializeDrizzleMigrations(
  aiProjectId: string,
  projectId: string,
  runner: SourceRunner,
) {
  const rows = await withProjectTransaction(projectId, "owner", async (client) =>
    (await client.query<{ revision: number; statements: unknown }>(
      `SELECT revision, to_jsonb(m)->'migration_sql' AS statements
       FROM bump_internal.migrations m ORDER BY revision LIMIT 501`,
    )).rows, undefined, true);

  if (rows.length > 500) return { files: [], complete: false };
  const existing = new Set((await runner.listFiles(aiProjectId, ".", true))
    .map(file => file.replace(/^\.\//, "").replace(/^\/app\//, "")));
  if (existing.has(journalPath)) {
    const saved = JSON.parse(await runner.readFile(aiProjectId, journalPath));
    if (saved.bumpManaged !== true) throw new Error("A custom Drizzle journal already exists.");
  }
  const entries = [];
  const files = [];
  let complete = true;
  for (const [index, row] of rows.entries()) {
    if (Number(row.revision) !== index + 1 || !Array.isArray(row.statements) ||
        !row.statements.every(statement => typeof statement === "string")) {
      complete = false;
      continue;
    }
    const tag = "bump_" + String(row.revision).padStart(6, "0");
    const file = `${directory}/${tag}.sql`;
    const content = `${marker}\n-- Requires the Bump app/auth schemas and this project's managed roles.\n` +
      row.statements.map(statement => statement.replace(/;\s*$/, "") + ";").join("\n--> statement-breakpoint\n") + "\n";
    if (existing.has(file)) {
      if ((await runner.readFile(aiProjectId, file)).replace(/\r\n/g, "\n") !== content)
        throw new Error(`The saved migration ${file} differs from the database history.`);
    } else {
      await runner.writeFile(aiProjectId, file, content);
    }
    entries.push({ idx: index, version: "7", when: Number(row.revision), tag, breakpoints: true });
    files.push(file);
  }
  // Old ledger rows lack SQL. Export their newer records, but never mark an
  // incomplete sequence as a journal that Drizzle can apply from scratch.
  if (complete && entries.length) {
    await runner.writeFile(aiProjectId, journalPath, JSON.stringify({
      version: "7", dialect: "postgresql", bumpManaged: true, entries,
    }, null, 2) + "\n");
    files.push(journalPath);
  }
  return { files, complete };
}
