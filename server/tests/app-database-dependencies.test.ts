import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import {
  dependencyInventory,
  applyDependencyAdvisories,
  publicDependencyAdvisories,
} from "../services/app-security/dependency-analysis.js";
import { dependencyArchiveFiles } from "../services/app-security/dependency-archive.js";
import {
  relativeScanTime,
  scanDuration,
} from "../../src/lib/builder/security-presentation.js";
const entry = (version = "1.0.0", extra = {}) => ({
  version,
  resolved: `https://registry.npmjs.org/example/-/example-${version}.tgz`,
  integrity: "sha512-fixture",
  ...extra,
});
function files(extra: Record<string, unknown> = {}) {
  return {
    "package.json": JSON.stringify({
      dependencies: { example: "^1.0.0" },
      devDependencies: { tool: "^2.0.0" },
      scripts: { postinstall: "MUST NEVER RUN" },
    }),
    "package-lock.json": JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": {
          dependencies: { example: "^1.0.0" },
          devDependencies: { tool: "^2.0.0" },
        },
        "node_modules/example": entry(),
        "node_modules/tool": entry("2.0.0", {
          dev: true,
          resolved: "https://registry.npmjs.org/tool/-/tool-2.0.0.tgz",
        }),
        ...extra,
      },
    }),
  };
}
test("dependency inventory uses exact resolved public versions and retains runtime/development scope without scripts or secrets", () => {
  const result = dependencyInventory(files());
  assert.deepEqual(
    { ...result.payload },
    { example: ["1.0.0"], tool: ["2.0.0"] },
  );
  assert.deepEqual(
    result.packages.map((p) => [p.name, p.direct, p.scope, p.checked]),
    [
      ["example", true, "runtime", true],
      ["tool", true, "development", true],
    ],
  );
  assert.ok(!JSON.stringify(result).includes("MUST NEVER RUN"));
  assert.equal(result.limitations.length, 0);
});
test("private, unknown-scope, aliased, linked, Git and authenticated-registry entries never enter the advisory payload", () => {
  const input = files({
    "node_modules/@private/hidden": entry(),
    "node_modules/git": entry("1.0.0", {
      resolved: "git+https://private.example/repo",
    }),
    "node_modules/local": entry("1.0.0", { link: true }),
    "node_modules/auth": entry("1.0.0", {
      resolved: "https://person:private-token@registry.npmjs.org/auth.tgz",
    }),
    "node_modules/alias": entry("1.0.0", { name: "actual" }),
    "node_modules/misnamed-alias": entry(),
    "node_modules/parent/node_modules/example": entry("1.1.0"),
  });
  const inventory = dependencyInventory(input);
  assert.deepEqual(Object.keys(inventory.payload).sort(), ["example", "tool"]);
  assert.deepEqual(inventory.payload.example, ["1.0.0", "1.1.0"]);
  assert.ok(inventory.limitations.length);
  assert.ok(!JSON.stringify(inventory).includes("private-token"));
});
test("Bun inventory uses current resolved versions and requires public registry evidence", () => {
  const input = files();
  const manifest = JSON.parse(input["package.json"]);
  manifest.packageManager = "bun@1.4.4";
  const result = dependencyInventory({
    ...input,
    "package.json": JSON.stringify(manifest),
    "bun.lock": `{
      "lockfileVersion": 2,
      "workspaces": {"": ${JSON.stringify(manifest)}},
      "packages": {
        "example": ["example@1.1.0", "", {}, "sha512-new"],
        "tool": ["tool@2.0.0", "", {}, "sha512-fixture"],
        "secret-alias": ["hidden@1.0.0", "https://private.example/hidden", {}, "sha512-private"],
      },
    }`,
  });
  assert.deepEqual({ ...result.payload }, { tool: ["2.0.0"] });
  assert.equal(result.packages.find((p) => p.name === "example")?.version, "1.1.0");
  assert.ok(result.limitations.length);
  assert.ok(!JSON.stringify(result).includes("private.example"));
});
test("missing, stale or unsupported lockfiles and malicious manifests cannot be a clean resolved audit", () => {
  const missing = files();
  delete (missing as any)["package-lock.json"];
  const partial = dependencyInventory(missing);
  assert.equal(
    partial.packages.every((p) => !p.checked),
    true,
  );
  assert.deepEqual(partial.payload, {});
  assert.ok(partial.limitations.length);
  const input = files(),
    lock = JSON.parse(input["package-lock.json"]);
  lock.packages[""].dependencies.example = "^9.0.0";
  input["package-lock.json"] = JSON.stringify(lock);
  assert.throws(() => dependencyInventory(input), /do not match/);
  lock.lockfileVersion = 1;
  input["package-lock.json"] = JSON.stringify(lock);
  assert.throws(() => dependencyInventory(input), /versions 2 and 3/);
  assert.throws(
    () =>
      dependencyInventory({
        "package.json": JSON.stringify({ dependencies: ["not a map"] }),
      }),
    /Invalid/,
  );
  assert.throws(
    () => dependencyInventory({ "package.json": "x".repeat(262145) }),
    /bound/,
  );
});
test("advisories match exact semver ranges, deduplicate IDs, sort risk and reject unrequested or invalid response data", () => {
  const inventory = dependencyInventory(
    files({ "node_modules/parent/node_modules/example": entry("2.0.1") }),
  );
  const advisory = {
    id: 101,
    name: "example",
    severity: "high",
    title: "Synthetic advisory",
    vulnerable_versions: ">=1.0.0 <2.0.0",
    url: "https://github.com/advisories/GHSA-fixture",
  };
  const result = applyDependencyAdvisories(inventory.packages, {
    example: [advisory, advisory],
  });
  assert.equal(result[0].version, "1.0.0");
  assert.equal(result[0].issues.length, 1);
  assert.equal(result.find((p) => p.version === "2.0.1")!.issues.length, 0);
  const { name: _name, ...registryShape } = advisory;
  assert.equal(
    applyDependencyAdvisories(dependencyInventory(files()).packages, {
      example: [registryShape],
    })[0].issues.length,
    1,
  );
  for (const response of [
    null,
    [],
    { unexpected: [advisory] },
    { example: [{ ...advisory, vulnerable_versions: "not a version" }] },
    { example: [{ ...advisory, severity: "clean" }] },
    { example: [{ ...advisory, name: "another-package" }] },
  ])
    assert.throws(
      () => applyDependencyAdvisories(inventory.packages, response),
      /Invalid/,
    );
});
test("advisory transport has a fixed destination, only public name/version JSON, no redirects or credentials, and bounded error handling", async () => {
  const previous = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = (async (url, options) => {
      calls++;
      assert.equal(
        url,
        "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk",
      );
      assert.equal(options?.redirect, "error");
      assert.deepEqual(JSON.parse(String(options?.body)), {
        example: ["1.0.0"],
      });
      assert.equal(new Headers(options?.headers).has("authorization"), false);
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    assert.deepEqual(
      await publicDependencyAdvisories({ example: ["1.0.0"] }),
      {},
    );
    assert.equal(calls, 1);
    assert.deepEqual(await publicDependencyAdvisories({}), {});
    assert.equal(calls, 1);
    globalThis.fetch = (async () =>
      new Response("upstream private error", { status: 503 })) as typeof fetch;
    await assert.rejects(
      () => publicDependencyAdvisories({ example: ["1.0.0"] }),
      /unavailable/,
    );
    globalThis.fetch = (async () =>
      new Response("x", {
        headers: { "content-length": String(3 * 1024 * 1024) },
      })) as typeof fetch;
    await assert.rejects(
      () => publicDependencyAdvisories({ example: ["1.0.0"] }),
      /bound/,
    );
  } finally {
    globalThis.fetch = previous;
  }
});
function archive(
  entries: Array<{ name: string; content?: string; type?: string }>,
) {
  const chunks: Buffer[] = [];
  for (const { name, content = "", type = "0" } of entries) {
    const data = Buffer.from(content),
      header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write("0000644\0", 100, 8);
    header.write("0000000\0", 108, 8);
    header.write("0000000\0", 116, 8);
    header.write(data.length.toString(8).padStart(11, "0") + "\0", 124, 12);
    header.write("00000000000\0", 136, 12);
    header.fill(32, 148, 156);
    header.write(type, 156, 1);
    if (type === "2") header.write("outside-target", 157, 100);
    header.write("ustar\0", 257, 6);
    header.write(
      [...header]
        .reduce((a, b) => a + b, 0)
        .toString(8)
        .padStart(6, "0") + "\0 ",
      148,
      8,
    );
    chunks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return Readable.from(
    gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)])),
  );
}
test("immutable archive reader returns only root manifests and rejects duplicate/link/oversized data without extracting or executing", async () => {
  const result = await dependencyArchiveFiles(
    archive([
      {
        name: "./package.json",
        content: '{"scripts":{"postinstall":"never execute"}}',
      },
      { name: "package-lock.json", content: '{"lockfileVersion":3}' },
      { name: ".env", content: "never return" },
      { name: "../package.json", content: "traversal" },
      { name: "src/package.json", content: "nested" },
    ]),
  );
  assert.deepEqual(Object.keys(result).sort(), [
    "package-lock.json",
    "package.json",
  ]);
  assert.ok(!JSON.stringify(result).includes("never return"));
  await assert.rejects(
    () =>
      dependencyArchiveFiles(
        archive([
          { name: "package.json", content: "{}" },
          { name: "./package.json", content: "{}" },
        ]),
      ),
    /duplicate/,
  );
  await assert.rejects(
    () =>
      dependencyArchiveFiles(
        archive([{ name: "package-lock.json", type: "2" }]),
      ),
    /linked/,
  );
  await assert.rejects(
    () =>
      dependencyArchiveFiles(
        archive([{ name: "package.json", content: "x".repeat(262145) }]),
      ),
    /oversized/,
  );
  const controller = new AbortController(),
    stall = new Readable({ read() {} }),
    work = dependencyArchiveFiles(stall, controller.signal);
  controller.abort();
  await assert.rejects(work, /timed out/);
});
test("scan freshness uses readable seconds through years and measured durations without negative times", () => {
  const now = Date.parse("2026-10-28T10:00:00Z");
  for (const [seconds, expected] of [
    [0, "just now"],
    [45, "45 seconds ago"],
    [120, "2 minutes ago"],
    [7200, "2 hours ago"],
    [86400, "1 day ago"],
    [2592000, "1 month ago"],
    [63072000, "2 years ago"],
  ] as const)
    assert.equal(
      relativeScanTime(new Date(now - seconds * 1000).toISOString(), now),
      expected,
    );
  assert.equal(
    relativeScanTime(new Date(now + 60000).toISOString(), now),
    "just now",
  );
  assert.equal(
    scanDuration(new Date(now).toISOString(), now + 135000),
    "2m 15s",
  );
  assert.equal(relativeScanTime("invalid", now), "Unknown time");
});
