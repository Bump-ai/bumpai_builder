import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { localEnvironment } from "./local-env.mjs";
Object.assign(process.env, localEnvironment());
const { executeLocalFunction } =
  await import("../server/services/app-functions/local-executor.ts");
const { AppDatabaseError } =
  await import("../server/services/app-database/config.ts");
const deny = async () => {
  throw new AppDatabaseError("This table/action was not granted.");
};
let groups = 0;
const pass = (name) => {
  groups++;
  console.log(`PASS ${name}`);
};
const result = await executeLocalFunction(
  "export default async (input, context) => ({hello: input.name, uid: context.identity.id})",
  { name: "Fixture" },
  { id: "member-a" },
  deny,
);
assert.deepEqual(result.value, { hello: "Fixture", uid: "member-a" });
pass(
  "Real disposable Docker execution returns project input and trusted identity",
);
process.env.BUMP_FUNCTION_TEST_PARENT_SECRET = "never-pass-this-to-a-project";
const isolation = await executeLocalFunction(
  `import fs from 'node:fs/promises'; export default async () => {
  const result = { leaked: process.env.BUMP_FUNCTION_TEST_PARENT_SECRET || null, platformFiles: false, rootWritable: false, networkReachable: false };
  try { await fs.readFile('/app/.local/env'); result.platformFiles = true; } catch {}
  try { await fs.writeFile('/escape-test', 'unsafe'); result.rootWritable = true; } catch {}
  try { await fetch('http://169.254.169.254/computeMetadata/v1/', {signal: AbortSignal.timeout(500)}); result.networkReachable = true; } catch {}
  return result;
}`,
  null,
  null,
  deny,
);
assert.deepEqual(isolation.value, {
  leaked: null,
  platformFiles: false,
  rootWritable: false,
  networkReachable: false,
});
delete process.env.BUMP_FUNCTION_TEST_PARENT_SECRET;
pass(
  "Parent secrets, project/platform filesystem, root writes and metadata networking are unavailable",
);
const operations = [];
const data = await executeLocalFunction(
  `export default async (_, context) => { console.log('Bearer ' + 'a'.repeat(43)); const a=await context.data({table:'notes',action:'select'}); let denied=false; try{await context.data({table:'auth.users',action:'select'})}catch{denied=true} return {a,denied}; }`,
  null,
  { id: "member-a" },
  async (query, operation) => {
    operations.push(operation);
    if (query.table !== "notes")
      throw new AppDatabaseError("This table/action was not granted.");
    return { rows: [{ id: "allowed" }] };
  },
);
assert.deepEqual(data.value, {
  a: { rows: [{ id: "allowed" }] },
  denied: true,
});
assert.deepEqual(operations, ["0", "1"]);
assert.ok(data.logs.every((log) => !log.message.includes("a".repeat(43))));
pass(
  "Bounded broker RPC preserves operation identities and propagates denied grants with redacted logs",
);
await assert.rejects(
  executeLocalFunction(
    "export default async () => { while(true){} }",
    null,
    null,
    deny,
    undefined,
    2500,
  ),
  (error) => error.code === "APP_FUNCTION_TIMEOUT",
);
await assert.rejects(
  executeLocalFunction(
    `export default async () => 'x'.repeat(70000)`,
    null,
    null,
    deny,
  ),
);
await assert.rejects(
  executeLocalFunction(
    `export default async () => { process.stdout.write('untrusted non-protocol output\\n'); return null; }`,
    null,
    null,
    deny,
  ),
);
pass(
  "CPU loops, oversized results and forged output protocols fail within disposable runtime limits",
);
for (const oversized of [false, true]) {
  const { stdout } = await promisify(execFile)(
    process.env.BUMP_LOCAL_DOCKER_COMMAND || "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--pids-limit",
      "64",
      "--memory",
      "128m",
      "--cpus",
      "0.25",
      "--user",
      "1000:1000",
      "--tmpfs",
      "/tmp:rw,noexec,nosuid,size=16m",
      "--mount",
      `type=bind,source=${path.resolve("server/functions")},target=/runtime,readonly`,
      "--mount",
      `type=bind,source=${path.resolve("dev/fixtures/function-cloud-bridge.mjs")},target=/fixture.mjs,readonly`,
      process.env.BUMP_LOCAL_FUNCTION_IMAGE ||
        "node:24-bookworm-slim@sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205",
      "node",
      "/fixture.mjs",
      ...(oversized ? ["--oversized"] : []),
    ],
    { windowsHide: true, timeout: 30000, maxBuffer: 4096 },
  );
  assert.equal(JSON.parse(stdout.trim()).passed, true);
  pass(
    oversized
      ? "Actual networkless cloud bridge rejects broker bodies above its bounded envelope"
      : "Actual networkless cloud bridge handles twenty maximum-size escaped secrets with bounded source/input",
  );
}
console.log(
  `${groups} isolated local function groups passed. No cloud workload or external service was invoked.`,
);
