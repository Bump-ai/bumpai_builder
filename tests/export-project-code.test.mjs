import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as tar from "tar";

import {
  convertProjectTarGzToZip,
  projectExportFilename,
} from "../server/services/ProjectExportService.ts";
import { projectExportFilenameFromDisposition } from "../src/lib/api/project-export-response.ts";

function zipEntryNames(zip) {
  const names = [];
  for (let offset = 0; offset + 46 <= zip.length; offset += 1) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) continue;
    const filenameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    names.push(zip.subarray(offset + 46, offset + 46 + filenameLength).toString("utf8"));
    offset += 45 + filenameLength + extraLength + commentLength;
  }
  return names;
}

test("converts the internal tar.gz checkpoint into a user-facing ZIP", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "bumpai-export-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = path.join(root, "project");
  await mkdir(path.join(project, "src"), { recursive: true });
  await mkdir(path.join(project, ".bumpai"), { recursive: true });
  await mkdir(path.join(project, "packages", "demo", "node_modules", "private-package"), { recursive: true });
  await writeFile(path.join(project, "package.json"), '{"name":"demo"}\n');
  await writeFile(path.join(project, "src", "App.tsx"), "export function App() { return null; }\n");
  const longFilename = `${"component-".repeat(12)}page.tsx`;
  await writeFile(path.join(project, "src", longFilename), "export default null;\n");
  await writeFile(path.join(project, ".env"), "SECRET=do-not-export\n");
  await writeFile(path.join(project, ".env.example"), "PUBLIC_API_URL=\n");
  await writeFile(path.join(project, ".bumpai", "build_success"), "");
  await writeFile(path.join(project, "packages", "demo", "node_modules", "private-package", "index.js"), "ignored");

  const source = path.join(root, "project.tar.gz");
  const destination = path.join(root, "project.zip");
  await tar.c({ cwd: project, file: source, gzip: true }, ["."]);
  await convertProjectTarGzToZip(source, destination);

  const zip = await readFile(destination);
  const entries = zipEntryNames(zip);
  assert.equal(zip.subarray(0, 2).toString("ascii"), "PK");
  assert.ok(entries.includes("package.json"));
  assert.ok(entries.includes("src/App.tsx"));
  assert.ok(entries.includes(`src/${longFilename}`));
  assert.ok(entries.includes(".env.example"));
  assert.ok(!entries.includes(".env"));
  assert.ok(!entries.some((entry) => entry.includes(".bumpai")));
  assert.ok(!entries.some((entry) => entry.includes("node_modules")));
});

test("creates Windows-friendly project ZIP filenames", () => {
  assert.equal(projectExportFilename("ZenithLaptops — Next Gen!", "abc123"), "zenithlaptops-next-gen.zip");
  assert.equal(projectExportFilename("---", "abc123"), "bumpai-project-abc123.zip");
  assert.equal(
    projectExportFilenameFromDisposition('attachment; filename="zenith-laptops.zip"', "fallback.zip"),
    "zenith-laptops.zip",
  );
  assert.equal(
    projectExportFilenameFromDisposition('attachment; filename="unexpected.tar.gz"', "fallback.zip"),
    "fallback.zip",
  );
});

test("downloads the ZIP through the authenticated client instead of direct navigation", async () => {
  const [builderApi, fileTree] = await Promise.all([
    readFile(new URL("../src/lib/api/builder.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/components/builder/code/file-tree.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(builderApi, /authenticatedBuilderFetch\(`\/api\/project\/export\/\$\{projectId\}`/);
  assert.match(builderApi, /Accept: "application\/zip"/);
  assert.match(builderApi, /blob: await response\.blob\(\)/);
  assert.doesNotMatch(fileTree, /\.tar\.gz/);
  assert.match(fileTree, /await downloadProjectCode\(projectId\)/);
});

test("keeps ZIP exports behind bearer authentication and ownership validation", async () => {
  const routeSource = await readFile(new URL("../server/routes/aiSessionRoutes.ts", import.meta.url), "utf8");
  const authPosition = routeSource.indexOf("router.use(requireAuth, attachUser)");
  const exportPosition = routeSource.indexOf("router.get('/project/export/:projectId', validateProjectOwnership");

  assert.ok(authPosition >= 0, "AI session routes must require bearer authentication");
  assert.ok(exportPosition > authPosition, "the export route must remain behind authentication");
  assert.match(routeSource, /Content-Type', 'application\/zip'/);
  assert.doesNotMatch(routeSource, /templates\/react-vite-src\.tar\.gz/);
});
