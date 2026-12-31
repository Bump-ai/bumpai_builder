import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { archiveRecords } from "../services/app-database/archive.js";
import {
  preparePortability,
  encryptPortability,
} from "../services/app-database/portability.js";
import { decryptDatabasePortability } from "../../scripts/decrypt-database-portability.mjs";
import {
  signDatabaseReview,
  verifyDatabaseReview,
} from "../services/app-database/reviews.js";
test("database review claims bind actor/project/purpose and reject tampering or expiry", () => {
  process.env.BUMP_DATABASE_ROLE_SECRET = "fixture-only-".repeat(4);
  const token = signDatabaseReview("project-a", "owner-a", "editor-write", {
    hash: "fixture",
  });
  assert.equal(
    verifyDatabaseReview(token, "project-a", "owner-a", "editor-write").hash,
    "fixture",
  );
  for (const args of [
    ["project-b", "owner-a", "editor-write"],
    ["project-a", "owner-b", "editor-write"],
    ["project-a", "owner-a", "remove-backend"],
  ])
    assert.throws(() =>
      verifyDatabaseReview(token, ...(args as [string, string, string])),
    );
  assert.throws(() =>
    verifyDatabaseReview(token + "x", "project-a", "owner-a", "editor-write"),
  );
  const original = Date.now;
  try {
    Date.now = () => original() + 300001;
    assert.throws(() =>
      verifyDatabaseReview(token, "project-a", "owner-a", "editor-write"),
    );
  } finally {
    Date.now = original;
  }
});
test("streaming archive rejects oversized records, truncated final lines and malformed gzip", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "bump-archive-test-")),
    filename = path.join(directory, "data.gz");
  try {
    const consume = async () => {
      for await (const _ of archiveRecords(filename)) {
        /* consume the bounded stream */
      }
    };
    await writeFile(
      filename,
      gzipSync(JSON.stringify({ row: "x".repeat(2 * 1024 * 1024) }) + "\n"),
    );
    await assert.rejects(consume, /2 MB/);
    await writeFile(filename, gzipSync('{"incomplete":true}'));
    await assert.rejects(consume, /incomplete/);
    await writeFile(filename, "not gzip");
    await assert.rejects(consume);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("private portability round-trips offline and rejects wrong passwords, tampering, cross-project wrapping and existing destinations", async () => {
  process.env.BUMP_LOCAL_MODE = "true";
  process.env.BUMP_DATABASE_ADMIN_URL =
    "postgres://test:test@127.0.0.1:55432/postgres";
  process.env.BUMP_DATABASE_ROLE_SECRET = "fixture-only-".repeat(4);
  const directory = await mkdtemp(
      path.join(tmpdir(), "bump-portability-test-"),
    ),
    source = path.join(directory, "source.gz"),
    encrypted = path.join(directory, "private.bumpdb"),
    output = path.join(directory, "restored.gz"),
    project = "123456789012345678901234",
    passphrase = "fixture separate passphrase 2026";
  try {
    const bytes = gzipSync("private account fixture\n");
    await writeFile(source, bytes);
    const settings = await preparePortability(project, passphrase);
    assert.equal(JSON.stringify(settings).includes(passphrase), false);
    await encryptPortability(project, source, encrypted, settings);
    await assert.rejects(
      decryptDatabasePortability(
        encrypted,
        output,
        "wrong but long passphrase",
      ),
    );
    await assert.rejects(access(output));
    await decryptDatabasePortability(encrypted, output, passphrase);
    assert.deepEqual(await readFile(output), bytes);
    await assert.rejects(
      decryptDatabasePortability(encrypted, output, passphrase),
    );
    assert.deepEqual(await readFile(output), bytes);
    await assert.rejects(
      encryptPortability(
        "123456789012345678901235",
        source,
        path.join(directory, "cross-project"),
        settings,
      ),
    );
    const altered = await readFile(encrypted);
    altered[altered.length - 1] ^= 1;
    await writeFile(encrypted, altered);
    await rm(output);
    await assert.rejects(
      decryptDatabasePortability(encrypted, output, passphrase),
    );
    await assert.rejects(access(output));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
