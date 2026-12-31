// Real private publisher with an isolated local runner HTTP stub and GCS emulator.
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";

function artifact(entries) {
  const blocks = [];
  for (const { name, body = "", link } of entries) {
    const data = Buffer.from(body),
      header = Buffer.alloc(512);
    header.write(name, 0, 100);
    for (const [offset, length, value] of [
      [100, 8, 420],
      [108, 8, 0],
      [116, 8, 0],
      [124, 12, link ? 0 : data.length],
      [136, 12, 0],
    ])
      header.write(
        value.toString(8).padStart(length - 1, "0") + "\0",
        offset,
        length,
      );
    header.fill(32, 148, 156);
    header.write(link ? "2" : "0", 156);
    if (link) header.write(link, 157, 100);
    header.write("ustar\0", 257, 6);
    header.write("00", 263, 2);
    header.write(
      [...header]
        .reduce((sum, n) => sum + n, 0)
        .toString(8)
        .padStart(6, "0") + "\0 ",
      148,
      8,
    );
    blocks.push(header);
    if (!link && data.length)
      blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

export async function testDatabasePreviewContract({
  project,
  postgresProjects,
  pass,
}) {
  assert.equal(process.env.BUMP_LOCAL_MODE, "true");
  const [
    { default: express },
    { once },
    { ensureProjectBackend },
    schema,
    source,
    { RemoteExecutionService },
    { InternalPublishService },
    { createStorage },
    { getProjectsBucketName },
    { projectStoragePrefix, resolveInternalPreviewPrefix },
  ] = await Promise.all([
    import("express"),
    import("node:events"),
    import("../server/services/app-database/service.ts"),
    import("../server/services/app-database/schema.ts"),
    import("../server/services/app-database/source.ts"),
    import("../server/services/RemoteExecutionService.ts"),
    import("../server/services/InternalPublishService.ts"),
    import("../server/local/storage.ts"),
    import("../server/utils/runtimeStorageConfig.ts"),
    import("../server/services/projectStorage.ts"),
  ]);
  const item = await project("native-preview-contract"),
    projectId = String(item._id),
    aiId = String(item.aiProjectId);
  postgresProjects.push(projectId);
  const prefix = `${projectStoragePrefix(item.userId, aiId)}preview/`;
  assert.match(
    prefix,
    /^projects\/user-local_owner\/project-[a-f0-9]{24}\/preview\/$/,
  );
  const bucket = createStorage().bucket(getProjectsBucketName());
  await ensureProjectBackend(projectId);
  const { AppDatabaseBinding } = await import(
    "../server/models/AppDatabase.mongoose.ts"
  );
  // This fixture is not part of the parent's scheduled-maintenance assertions.
  await AppDatabaseBinding.updateOne(
    { projectId },
    { $set: { maintenanceAfter: new Date(Date.now() + 86_400_000) } },
  );
  await schema.applyDatabaseMigration(
    projectId,
    [
      {
        name: "preview_records",
        access: "private",
        columns: [{ name: "title", type: "text", nullable: false }],
      },
    ],
    0,
  );
  const files = new Map();
  const guard = (id) => assert.equal(String(id), aiId);
  const runner = {
    listFiles: async (id) => {
      guard(id);
      return [...files.keys()];
    },
    readFile: async (id, name) => {
      guard(id);
      if (!files.has(name)) throw Error("Fixture source missing");
      return files.get(name);
    },
    writeFile: async (id, name, value) => {
      guard(id);
      files.set(name, value);
    },
  };
  await source.materializeDatabase(aiId, projectId, runner);
  const {testPresetAccessEvidence}=await import('./test-preset-access-evidence.mjs');
  await testPresetAccessEvidence(projectId,await schema.getDatabaseSchema(projectId));
  let buildCount = 0,
    tarball = artifact([
      { name: "index.html", body: "<h1>Verified native preview</h1>" },
      { name: source.BACKEND_MANIFEST, body: "null\n" },
    ]);
  const app = express();
  app.use((req, res, next) =>
    req.headers["x-fixture-runner"] === "isolated-local-preview"
      ? next()
      : res.sendStatus(403),
  );
  app.post("/_agent/build/publish", (_req, res) => {
    buildCount++;
    res.json({ success: true });
  });
  app.get("/_agent/download", (_req, res) =>
    res.type("application/gzip").send(tarball),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const previousMode = process.env.RUNNER_POOL_V2;
  const methods = [
    "listFiles",
    "readFile",
    "writeFile",
    "getControlIdentity",
    "exec",
  ];
  const saved = Object.fromEntries(
    methods.map((name) => [name, RemoteExecutionService[name]]),
  );
  try {
    process.env.RUNNER_POOL_V2 = "false";
    Object.assign(RemoteExecutionService, runner, {
      getControlIdentity: async (id) => {
        guard(id);
        return {
          baseUrl: `http://127.0.0.1:${server.address().port}`,
          headers: { "x-fixture-runner": "isolated-local-preview" },
        };
      },
      exec: async (id, command) => {
        guard(id);
        assert.equal(command, "rm /tmp/dist.tar.gz");
        return { stdout: "", stderr: "", exitCode: 0 };
      },
    });
    assert.equal(
      await InternalPublishService.publishInternal(aiId, item.userId),
      true,
    );
    const publishedPrefix = await resolveInternalPreviewPrefix(aiId, bucket);
    assert.ok(publishedPrefix.startsWith(`${prefix}versions/`));
    const previewIndex = bucket.file(`${publishedPrefix}index.html`);
    const proof = JSON.parse(
      (
        await bucket.file(publishedPrefix + source.BACKEND_MANIFEST).download()
      )[0].toString(),
    );
    assert.equal(proof.projectId, projectId);
    assert.equal(proof.schema.tables[0].name, "preview_records");
    const original = (await previewIndex.download())[0];
    const valid = files.get("src/integrations/bump-database/schema.json");
    const invalid = JSON.parse(valid);
    invalid.schema.tables[0].columns.push({
      name: "nonexistent",
      type: "text",
      nullable: false,
    });
    files.set(
      "src/integrations/bump-database/schema.json",
      JSON.stringify(invalid),
    );
    assert.equal(
      await InternalPublishService.publishInternal(aiId, item.userId),
      false,
    );
    assert.equal(buildCount, 1);
    assert.equal(
      await resolveInternalPreviewPrefix(aiId, bucket),
      publishedPrefix,
    );
    assert.deepEqual((await previewIndex.download())[0], original);
    files.set("src/integrations/bump-database/schema.json", valid);
    tarball = artifact([
      { name: "index.html", body: "<h1>Must not replace preview</h1>" },
      { name: "fixture-link", link: "index.html" },
    ]);
    assert.equal(
      await InternalPublishService.publishInternal(aiId, item.userId),
      false,
    );
    assert.equal(buildCount, 2);
    assert.equal(
      await resolveInternalPreviewPrefix(aiId, bucket),
      publishedPrefix,
    );
    assert.deepEqual((await previewIndex.download())[0], original);
    const [storedFiles] = await bucket.getFiles({ prefix });
    assert.deepEqual(
      storedFiles.map((file) => file.name).sort(),
      [publishedPrefix + source.BACKEND_MANIFEST, previewIndex.name].sort(),
    );
    pass(
      "Private previews stamp authoritative native backend contracts and reject incompatible source or linked artifacts without replacing the previous preview",
    );
  } finally {
    Object.assign(RemoteExecutionService, saved);
    if (previousMode === undefined) delete process.env.RUNNER_POOL_V2;
    else process.env.RUNNER_POOL_V2 = previousMode;
    await new Promise((resolve) => server.close(resolve));
    await bucket.deleteFiles({ prefix });
  }
}
