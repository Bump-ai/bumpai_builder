import { createHash } from "node:crypto";
import { mkdtemp, open, rm, stat } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip, createGunzip } from "node:zlib";
import Cursor from "pg-cursor";
import type { PoolClient } from "pg";
import {
  AppDatabaseError,
  databaseConfig,
  projectNames,
  quoteIdentifier as q,
} from "./config.js";
import { withProjectTransaction } from "./postgres.js";
import { assertDatabaseVerified } from "./schema.js";
import { dependencyOrder } from "./relationships.js";
import { MAX_MANAGED_TABLES } from "./limits.js";
import {
  prepareAccountRecovery,
  restoreAccountRecord,
  finishAccountRecovery,
} from "./account-recovery.js";
import { createStorage } from "../../local/storage.js";
import { getProjectsBucketName } from "../../utils/runtimeStorageConfig.js";
import { reserveArchiveCapacity } from "./admission.js";

// Bounds apply before JSON parsing and before accumulating a complete row.
export const ARCHIVE_MAX_BYTES = 512 * 1024 * 1024;
const MAX_LINE = 2 * 1024 * 1024;
export interface ArchiveHeader {
  type: "header";
  version: 2;
  projectId: string;
  revision: number;
  definitions: any[];
  includesAccounts: boolean;
}
export interface LocalArchive {
  directory: string;
  filename: string;
  header: ArchiveHeader;
  sizeBytes: number;
  checksum: string;
}
export async function removeArchive(archive: Pick<LocalArchive, "directory">) {
  const root = path.resolve(tmpdir()),
    target = path.resolve(archive.directory),
    relative = path.relative(root, target);
  if (
    path.dirname(target) !== root ||
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    !/^bump-db-[A-Za-z0-9]{6}$/.test(path.basename(target))
  )
    throw new Error("Archive cleanup path is outside its temporary workspace.");
  await rm(archive.directory, { recursive: true, force: true });
}
async function workspace() {
  return mkdtemp(path.join(tmpdir(), "bump-db-"));
}
async function rows(
  client: PoolClient,
  sql: string,
  each: (row: any) => Promise<void>,
) {
  const cursor = client.query(new Cursor(sql));
  try {
    while (true) {
      const batch = await cursor.read(8);
      for (const row of batch) await each(row);
      if (batch.length < 8) break;
    }
  } finally {
    await cursor.close();
  }
}
export async function createArchive(
  projectId: string,
  includeAccounts: boolean,
): Promise<LocalArchive> {
  const release = await reserveArchiveCapacity();
  try {
    return await createArchiveReserved(projectId, includeAccounts);
  } finally {
    await release();
  }
}
async function createArchiveReserved(
  projectId: string,
  includeAccounts: boolean,
): Promise<LocalArchive> {
  await assertDatabaseVerified(projectId);
  const directory = await workspace(),
    raw = path.join(directory, "data.jsonl"),
    filename = path.join(directory, "archive.gz");
  const handle = await open(raw, "wx", 0o600),
    deadline = Date.now() + 300_000;
  let total = 0,
    count = 0,
    header!: ArchiveHeader;
  async function append(value: unknown) {
    const line = JSON.stringify(value) + "\n",
      length = Buffer.byteLength(line);
    total += length;
    if (length > MAX_LINE || total > ARCHIVE_MAX_BYTES || Date.now() > deadline)
      throw new AppDatabaseError(
        "Archive exceeded its 512 MB, 2 MB per-record or five-minute limit. Contact an operator for managed recovery.",
        "APP_DATABASE_ARCHIVE_LIMIT",
        413,
      );
    await handle.write(line);
  }
  try {
    await withProjectTransaction(
      projectId,
      "owner",
      async (client) => {
        const revision = (
          await client.query("SELECT revision FROM bump_internal.state")
        ).rows[0].revision;
        const definitions = (
          await client.query(
            "SELECT definition FROM bump_internal.tables ORDER BY name",
          )
        ).rows.map((row) => row.definition);
        header = {
          type: "header",
          version: 2,
          projectId,
          revision,
          definitions,
          includesAccounts: includeAccounts,
        };
        await append(header);
        await client.query(
          `SET LOCAL ROLE ${q(projectNames(projectId).manager)}`,
        );
        for (const definition of dependencyOrder(definitions))
          if (!definition.viewOf)
            await rows(
              client,
              `SELECT * FROM app.${q(definition.name)} ORDER BY id`,
              async (row) => {
                await append({ type: "row", table: definition.name, row });
                count++;
              },
            );
        await client.query(
          `SET LOCAL ROLE ${q(projectNames(projectId).owner)}`,
        );
        if (includeAccounts)
          for (const table of ["users", "settings"])
            await rows(
              client,
              `SELECT id,data FROM auth.${q(table)} ORDER BY id`,
              async (row) => {
                await append({ type: "account", table, row });
                count++;
              },
            );
        await append({ type: "complete", count });
      },
      undefined,
      true,
      "REPEATABLE READ",
    );
    await handle.close();
    const hash = createHash("sha256");
    await pipeline(
      createReadStream(raw),
      createGzip(),
      new Transform({
        transform(chunk, _encoding, callback) {
          hash.update(chunk);
          callback(null, chunk);
        },
      }),
      createWriteStream(filename, { flags: "wx", mode: 0o600 }),
      { signal: AbortSignal.timeout(120_000) },
    );
    await rm(raw);
    return {
      directory,
      filename,
      header,
      sizeBytes: (await stat(filename)).size,
      checksum: hash.digest("hex"),
    };
  } catch (error) {
    await handle.close().catch(() => {});
    await removeArchive({ directory });
    throw error;
  }
}
export async function uploadArchive(
  archive: LocalArchive,
  object: string,
  format: "bump-jsonl-v2" | "csv-v1" = "bump-jsonl-v2",
) {
  const file = createStorage().bucket(getProjectsBucketName()).file(object);
  await pipeline(
    createReadStream(archive.filename),
    file.createWriteStream({
      resumable: false,
      contentType: "application/gzip",
      metadata: {
        cacheControl: "private, no-store",
        metadata: {
          projectId: archive.header.projectId,
          sha256: archive.checksum,
          format,
        },
      },
      preconditionOpts: { ifGenerationMatch: 0 },
    }),
    { signal: AbortSignal.timeout(120_000) },
  );
  const [metadata] = await file.getMetadata();
  return String(metadata.generation);
}
export async function downloadArchive(record: {
  object: string;
  checksum: string;
  generation?: string;
}) {
  const file = createStorage()
    .bucket(getProjectsBucketName())
    .file(
      record.object,
      record.generation ? { generation: record.generation } : undefined,
    );
  const [metadata] = await file.getMetadata();
  if (
    !Number.isFinite(Number(metadata.size)) ||
    Number(metadata.size) > ARCHIVE_MAX_BYTES
  )
    throw new AppDatabaseError("Archive exceeds its compressed size limit.");
  const directory = await workspace(),
    filename = path.join(directory, "archive.gz"),
    hash = createHash("sha256");
  let bytes = 0;
  try {
    await pipeline(
      createStorage()
        .bucket(getProjectsBucketName())
        .file(record.object, { generation: String(metadata.generation) })
        .createReadStream(),
      new Transform({
        transform(chunk, _encoding, callback) {
          bytes += chunk.length;
          if (bytes > ARCHIVE_MAX_BYTES)
            return callback(new Error("Archive limit"));
          hash.update(chunk);
          callback(null, chunk);
        },
      }),
      createWriteStream(filename, { flags: "wx", mode: 0o600 }),
      { signal: AbortSignal.timeout(120_000) },
    );
    if (hash.digest("hex") !== record.checksum)
      throw new AppDatabaseError("Recovery point checksum mismatch.");
    return { directory, filename };
  } catch (error) {
    await removeArchive({ directory });
    throw error;
  }
}
export async function* archiveRecords(filename: string): AsyncGenerator<any> {
  const source = createReadStream(filename),
    unzip = createGunzip();
  const completed = pipeline(source, unzip);
  void completed.catch(() => {});
  let buffer = Buffer.alloc(0),
    bytes = 0;
  const deadline = Date.now() + 300_000;
  try {
    for await (const chunk of unzip) {
      bytes += chunk.length;
      if (bytes > ARCHIVE_MAX_BYTES || Date.now() > deadline)
        throw new AppDatabaseError(
          "Archive exceeds its decompression or time limit.",
        );
      buffer = Buffer.concat([buffer, chunk]);
      let position: number;
      while ((position = buffer.indexOf(10)) >= 0) {
        if (position > MAX_LINE)
          throw new AppDatabaseError("Archive record exceeds 2 MB.");
        const line = buffer.subarray(0, position);
        buffer = buffer.subarray(position + 1);
        yield JSON.parse(line.toString("utf8"));
      }
      if (buffer.length > MAX_LINE)
        throw new AppDatabaseError("Archive record exceeds 2 MB.");
    }
    await completed;
    if (buffer.length) throw new AppDatabaseError("Archive is incomplete.");
  } finally {
    source.destroy();
    unzip.destroy();
    await completed.catch(() => {});
  }
}
export async function archiveHeader(filename: string, projectId: string) {
  for await (const header of archiveRecords(filename)) {
    if (
      header.type !== "header" ||
      header.version !== 2 ||
      header.projectId !== projectId ||
      !Array.isArray(header.definitions) ||
      header.definitions.length > MAX_MANAGED_TABLES ||
      header.includesAccounts !== true
    )
      throw new AppDatabaseError("Invalid project recovery point.");
    return header as ArchiveHeader;
  }
  throw new AppDatabaseError("Empty recovery point.");
}
export async function restoreArchiveRows(
  projectId: string,
  filename: string,
  header: ArchiveHeader,
  recoveryId?: string,
) {
  await withProjectTransaction(projectId, "owner", async (client) => {
    const current = (
      await client.query(
        "SELECT definition FROM bump_internal.tables ORDER BY name",
      )
    ).rows.map((row) => row.definition);
    const truncate = current.filter(
      (def) =>
        !def.viewOf &&
        header.definitions.some((saved) => saved.name === def.name),
    );
    if (truncate.length)
      await client.query(
        `TRUNCATE ${truncate.map((def) => `app.${q(def.name)}`).join(",")}`,
      );
    await prepareAccountRecovery(client);
    let count = 0,
      complete = false,
      first = true;
    for await (const record of archiveRecords(filename)) {
      if (first) {
        first = false;
        if (JSON.stringify(record) !== JSON.stringify(header))
          throw new AppDatabaseError("Archive header changed.");
        continue;
      }
      if (complete)
        throw new AppDatabaseError(
          "Unexpected content after archive completion.",
        );
      if (record.type === "complete") {
        if (record.count !== count)
          throw new AppDatabaseError("Archive count mismatch.");
        complete = true;
        continue;
      }
      if (record.type === "row") {
        const definition = header.definitions.find(
          (def) => def.name === record.table && !def.viewOf,
        );
        if (
          !definition ||
          !record.row ||
          typeof record.row !== "object" ||
          Array.isArray(record.row)
        )
          throw new AppDatabaseError("Unexpected archive table or row.");
        const entries = Object.entries(record.row),
          allowed = new Set([
            "id",
            "created_at",
            "user_id",
            ...definition.columns.map((column: any) => column.name),
          ]);
        if (!entries.length || entries.some(([key]) => !allowed.has(key)))
          throw new AppDatabaseError("Unexpected archive application field.");
        await client.query(
          `SET LOCAL ROLE ${q(projectNames(projectId).manager)}`,
        );
        await client.query(
          `INSERT INTO app.${q(definition.name)}(${entries.map(([key]) => q(key)).join(",")}) VALUES(${entries.map((_, index) => `$${index + 1}`).join(",")})`,
          entries.map(([key, value]) =>
            value !== null &&
            definition.columns.find((col: any) => col.name === key)?.type ===
              "json"
              ? JSON.stringify(value)
              : value,
          ),
        );
      } else if (
        record.type === "account" &&
        ["users", "settings"].includes(record.table)
      ) {
        if (
          !/^[a-f0-9]{24}$/.test(record.row?.id) ||
          String(record.row?.data?.projectId) !== header.projectId
        )
          throw new AppDatabaseError("Backup account identity mismatch.");
        await client.query(
          `SET LOCAL ROLE ${q(projectNames(projectId).owner)}`,
        );
        await restoreAccountRecord(
          client,
          record.table,
          record.row,
          header.projectId,
        );
      } else throw new AppDatabaseError("Unexpected archive record.");
      count++;
    }
    if (!complete) throw new AppDatabaseError("Recovery point is incomplete.");
    await client.query(`SET LOCAL ROLE ${q(projectNames(projectId).owner)}`);
    await finishAccountRecovery(client);
    await client.query("DELETE FROM bump_internal.operations");
    if (recoveryId)
      await client.query(
        "INSERT INTO bump_internal.operations(id,request_hash,actor,result) VALUES($1,$2,$3,$4)",
        [
          `recovery:${recoveryId}`,
          recoveryId,
          "backend-recovery",
          { projectId, committed: true },
        ],
      );
  });
}
