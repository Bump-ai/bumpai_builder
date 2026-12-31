import { createStorage } from "../local/storage.js";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { RemoteExecutionService } from "./RemoteExecutionService.js";
import { Readable } from "stream";
import * as tar from "tar";
import { getProjectsBucketName } from "../utils/runtimeStorageConfig.js";
import { getStaticAssetCacheControl } from "./staticAssetCache.js";
import { sendToSession } from "./SocketManager.js"; // ✅ Added
import { Session } from "../models.js"; // ✅ Added

import { randomUUID } from "node:crypto";
import { withRunnerHeavyWorkLease } from "./runners/RunnerPresenceService.js";
import {
  requireStorageProject,
  projectStoragePrefix,
  pinRunPreview,
} from "./projectStorage.js";
import ProjectMetadata from "../models/ProjectMetadata.mongoose.js";
import BuilderRunRevision from "../models/BuilderRunRevision.mongoose.js";
import {
  assertSupabaseManifest,
  prepareSupabaseBuild,
  SUPABASE_BUILD_MANIFEST,
  verifySupabaseBuildCurrent,
} from "./supabase/SupabaseBuildContract.js";
import {
  assertSupabaseDataManifest,
  prepareSupabaseDataBuild,
  SUPABASE_DATA_BUILD_MANIFEST,
  verifySupabaseDataBuildCurrent,
} from "./supabase/SupabaseDataBuildContract.js";
import {
  prepareAppBackendBuild,
  verifyBackendManifest,
  BACKEND_MANIFEST,
} from "./app-database/source.js";
import { sanitizeGenerationDiagnostic } from '../ai-engine/generationFailure.js';

export class InternalPublishService {
  private static storage = createStorage();

  private static getPrivateBucketName(): string {
    return getProjectsBucketName();
  }

  private static async *getFiles(dir: string): AsyncGenerator<string> {
    const dirents = await fs.readdir(dir, { withFileTypes: true });
    for (const dirent of dirents) {
      const res = path.resolve(dir, dirent.name);
      if (
        dirent.isSymbolicLink() ||
        (!dirent.isDirectory() && !dirent.isFile())
      )
        throw new Error(
          "Preview artifacts must contain only regular files and directories.",
        );
      if (dirent.isDirectory()) {
        yield* this.getFiles(res);
      } else {
        yield res;
      }
    }
  }

  private static getContentType(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    switch (ext) {
      case ".html":
        return "text/html";
      case ".css":
        return "text/css";
      case ".js":
        return "text/javascript";
      case ".json":
        return "application/json";
      case ".png":
        return "image/png";
      case ".jpg":
      case ".jpeg":
        return "image/jpeg";
      case ".svg":
        return "image/svg+xml";
      case ".ico":
        return "image/x-icon";
      case ".woff":
        return "font/woff";
      case ".woff2":
        return "font/woff2";
      default:
        return "application/octet-stream";
    }
  }

  public static async publishInternal(
    projectId: string,
    userId: string,
    requestId?: string,
    options: { background?: boolean; expectedRevision?: string; assertCurrent?: () => Promise<void> } = {},
  ): Promise<boolean> {
    const requestingUserId = userId;
    const storageProject = await requireStorageProject(projectId);
    userId = storageProject.userId;
    console.log(
      `[InternalPublish] 🔒 Starting internal preview build for project: ${projectId}`,
    );

    // Notify frontend that publishing (uploading to GCS) has started
    try {
      const activeSession = await Session.findOne({ project: projectId })
        .sort({ updatedAt: -1 })
        .lean();
      if (activeSession && !options.background) {
        sendToSession(activeSession._id.toString(), {
          type: "build_step",
          ...(requestId ? { requestId } : {}),
          step: {
            id: `publish-${Date.now()}`,
            role: "publish",
            status: "in-progress",
            label: "Uploading to cloud preview...",
          },
        });
      }
    } catch (e) {}

    const bucketName = this.getPrivateBucketName();
    const bucket = this.storage.bucket(bucketName);
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), `internal-publish-${projectId}-`),
    );
    let publishSucceeded = false;
    let sourceBuildFailed = false;
    const tarFilePath = path.join(tempDir, "dist.tar.gz");
    const gcsPrefix = `${projectStoragePrefix(userId, projectId)}preview/versions/${randomUUID()}/`;
    const artifactManifests = new Map<string, string>();
    const allowedManifests = new Set([BACKEND_MANIFEST, SUPABASE_BUILD_MANIFEST, SUPABASE_DATA_BUILD_MANIFEST]);
    const buildRunner = options.background ? {
      readFile: (id: string, file: string) => RemoteExecutionService.readFile(id, file),
      listFiles: (id: string, file: string, recursive?: boolean) => RemoteExecutionService.listFiles(id, file, recursive),
      async writeFile(_id: string, file: string, content: string) {
        const name = file.replace(/^public\//, '');
        if (!file.startsWith('public/') || !allowedManifests.has(name)) throw new Error('A maintained integration needs an update. Ask Bump to repair it before refreshing the static preview.');
        artifactManifests.set(name, content);
      },
    } : RemoteExecutionService;

    try {
      const backendProof = await prepareAppBackendBuild(
        projectId,
        buildRunner,
        String(storageProject._id),
      );
      const supabaseProof = await prepareSupabaseBuild(
        projectId,
        buildRunner,
      );
      const supabaseDataProof = await prepareSupabaseDataBuild(
        projectId,
        requestingUserId,
        buildRunner,
      );
      const identity =
        await RemoteExecutionService.getControlIdentity(projectId);
      await options.assertCurrent?.();

      const buildRequest = () =>
        fetch(`${identity.baseUrl}/_agent/build/publish`, {
          method: "POST",
          headers: { ...identity.headers, "Content-Type": "application/json" },
          signal: AbortSignal.timeout(6 * 60_000),
        });
      const buildResponse =
        process.env.RUNNER_POOL_V2 === "true"
          ? await withRunnerHeavyWorkLease(
              projectId,
              `publish-${randomUUID()}`,
              buildRequest,
            )
          : await buildRequest();

      if (!buildResponse.ok)
        throw new Error(
          `Agent build request failed: ${buildResponse.statusText}`,
        );
      const buildResult = await buildResponse.json();

      if (!buildResult.success) {
        sourceBuildFailed = true;
        throw new Error(`Internal build failed. Logs:\n${buildResult.output}`);
      }
      if (options.expectedRevision && buildResult.revision !== options.expectedRevision) throw new Error('Source changed before the static build completed. The next background save will retry.');
      await verifySupabaseBuildCurrent(
        projectId,
        supabaseProof,
        RemoteExecutionService,
      );
      await verifySupabaseDataBuildCurrent(
        projectId,
        requestingUserId,
        supabaseDataProof,
        RemoteExecutionService,
      );

      console.log(
        `[InternalPublish] ✅ Remote build successful. Downloading artifact...`,
      );

      const downloadResponse = await fetch(
        `${identity.baseUrl}/_agent/download?path=/tmp/dist.tar.gz`,
        {
          headers: identity.headers,
        },
      );

      if (!downloadResponse.ok)
        throw new Error(
          `Failed to download artifact: ${downloadResponse.statusText}`,
        );
      if (!downloadResponse.body)
        throw new Error(`Empty response body from artifact download`);

      const fileStream = require("fs").createWriteStream(tarFilePath);
      const webStream = Readable.fromWeb(downloadResponse.body as any);

      await new Promise((resolve, reject) => {
        webStream.pipe(fileStream).on("finish", resolve).on("error", reject);
      });

      const extractDir = path.join(tempDir, "dist");
      await fs.mkdir(extractDir, { recursive: true });
      let unsupportedEntry = false;
      await tar.x({
        file: tarFilePath,
        cwd: extractDir,
        strict: true,
        filter: (_name, entry) => {
          if (
            !("type" in entry) ||
            !["File", "OldFile", "Directory"].includes(entry.type)
          ) {
            unsupportedEntry = true;
            return false;
          }
          return true;
        },
      });
      if (unsupportedEntry)
        throw new Error(
          "Preview artifact links and special entries are not supported.",
        );
      // Checkpoint/private builds must satisfy the same native backend contract
      // as normal builds. Never change database state to fit restored code.
      if (backendProof)
        await verifyBackendManifest(backendProof, String(storageProject._id));
      const backendManifestPath = path.join(extractDir, BACKEND_MANIFEST);
      for (const [name, content] of artifactManifests) {
        const manifestPath = path.join(extractDir, name);
        await fs.unlink(manifestPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
        await fs.writeFile(manifestPath, content, { flag: 'wx', mode: 0o600 });
      }
      try {
        await fs.unlink(backendManifestPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      await fs.writeFile(
        backendManifestPath,
        JSON.stringify(backendProof) + "\n",
        { flag: "wx", mode: 0o600 },
      );
      if (supabaseProof) {
        assertSupabaseManifest(
          JSON.parse(
            await fs.readFile(
              path.join(extractDir, SUPABASE_BUILD_MANIFEST),
              "utf8",
            ),
          ),
          supabaseProof,
        );
      }
      if (supabaseDataProof) {
        assertSupabaseDataManifest(
          JSON.parse(
            await fs.readFile(
              path.join(extractDir, SUPABASE_DATA_BUILD_MANIFEST),
              "utf8",
            ),
          ),
          supabaseDataProof,
        );
        if (
          !supabaseDataProof.authRequired &&
          JSON.parse(
            await fs.readFile(
              path.join(extractDir, SUPABASE_BUILD_MANIFEST),
              "utf8",
            ),
          ) !== null
        ) {
          throw new Error(
            "A Data-only build cannot publish a stale authentication capability. Rebuild the app.",
          );
        }
      }

      let uploadCount = 0;
      for await (const filePath of this.getFiles(extractDir)) {
        const relativePath = path.relative(extractDir, filePath);
        const gcsObjectPath = `${gcsPrefix}${relativePath.replace(/\\/g, "/")}`;

        await bucket.upload(filePath, {
          destination: gcsObjectPath,
          metadata: {
            cacheControl: getStaticAssetCacheControl(relativePath),
            contentType: this.getContentType(filePath),
          },
        });
        uploadCount++;
      }

      if (uploadCount > 0) {
        await options.assertCurrent?.();
        if (typeof buildResult.revision === 'string') {
          await pinRunPreview(projectId, buildResult.revision, userId, gcsPrefix)
            .catch(() => console.warn('[InternalPublish] Run preview pin will retry.'));
          const currentSource = await RemoteExecutionService.sourceState(projectId);
          if (currentSource.revision !== buildResult.revision) throw new Error('Source changed during static preview upload. The last successful preview is retained.');
        }
        const pointer = await ProjectMetadata.updateOne(
          { aiProjectId: projectId, status: { $nin: ['deleted', 'restoring'] },
            ...(identity.runnerId ? { activeRunnerId: identity.runnerId, runnerLeaseVersion: identity.leaseVersion } : {}) },
          { $set: { internalPreviewStorageUserId: userId, internalPreviewPath: gcsPrefix,
            internalPreviewPreviousPath: storageProject.internalPreviewPath || '',
            internalPreviewRevision: buildResult.revision, hasSuccessfulBuild: true } },
        );
        if (pointer.matchedCount !== 1)
          throw new Error("Internal preview lost its project storage owner");
        publishSucceeded = true;
      }
      console.log(
        `[InternalPublish] ✅ Successfully uploaded ${uploadCount} files to private preview for project: ${projectId}`,
      );

      try {
        await RemoteExecutionService.exec(projectId, "rm /tmp/dist.tar.gz");
      } catch (e) {}
    } catch (error) {
      console.error(`[InternalPublish] ❌ Internal publish failed:`, error);
      const contractCode = typeof error === 'object' && error && 'code' in error ? String(error.code) : '';
      const sourceFailure = sourceBuildFailed || /^APP_DATABASE_(?:ERROR|REBUILD_REQUIRED|SETUP_REQUIRED)$/.test(contractCode) ||
        (error instanceof Error && error.message.startsWith('A maintained integration needs an update.'));
      if (options.expectedRevision && sourceFailure) await ProjectMetadata.updateOne({ aiProjectId: projectId }, { $set: {
        draftBuildError: sanitizeGenerationDiagnostic(error).slice(0, 4000), draftBuildErrorRevision: options.expectedRevision,
      } }).catch(() => {});
    } finally {
      // ✅ GUARANTEE THE FRONTEND UNLOCKS EVEN IF PUBLISH FAILS
      try {
        const activeSession = await Session.findOne({ project: projectId })
          .sort({ updatedAt: -1 })
          .lean();
        if (activeSession) {
          console.log(
            `[InternalPublish] 📡 Broadcasting fallback 'internal_preview_updated' to unlock UI for session: ${activeSession._id}`,
          );
          sendToSession(activeSession._id.toString(), {
            type: "internal_preview_updated",
            ...(requestId ? { requestId } : {}),
            projectId: projectId,
            success: publishSucceeded,
            ...(options.background ? { background: true } : {}),
          });
        }
      } catch (notifyErr) {}

      // Keep current + previous complete trees. An unknown DB acknowledgement
      // must never cause cleanup to delete an artifact that was selected.
      try {
        const selected = await ProjectMetadata.findOne({ aiProjectId: projectId }).select('internalPreviewPath internalPreviewPreviousPath').lean();
        const retired = publishSucceeded ? storageProject.internalPreviewPreviousPath : gcsPrefix;
        const versions = `${projectStoragePrefix(userId, projectId)}preview/versions/`;
        if (selected && retired && retired !== selected.internalPreviewPath && retired !== selected.internalPreviewPreviousPath &&
            retired.startsWith(versions) && /^[a-f0-9-]{36}\/$/.test(retired.slice(versions.length))) {
          const previewId = retired.slice(versions.length).replace(/[-/]/g, '');
          if (!await BuilderRunRevision.exists({ projectId, previewId })) {
            await bucket.deleteFiles({ prefix: retired });
          }
        }
      } catch { /* An unselected artifact can be reclaimed later; never risk the active preview. */ }

      try {
        await fs.rm(tempDir, { recursive: true, force: true });
      } catch (e) {}
    }

    return publishSucceeded;
  }
}
