import { Parser } from "tar";
import { createGunzip } from "node:zlib";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createStorage } from "../../local/storage.js";
import { getProjectsBucketName } from "../../utils/runtimeStorageConfig.js";
import { getVerifiedRestoreArtifact } from "../checkpoints/restoreArtifact.js";
import { sourceObjectPaths } from "../sourceBundle.js";

/** Read data only; never extract a file or run package/project code. */
export async function dependencyArchiveFiles(
  stream: Readable,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const parser = new Parser({ strict: true });
  const stop = (error: Error) => {
    parser.abort(error);
    stream.destroy(error);
  };
  const abort = () => stop(Error("Dependency archive inspection timed out"));
  signal?.addEventListener("abort", abort, { once: true });
  const files: Record<string, string> = Object.create(null),
    seen = new Set<string>();
  let entries = 0,
    compressed = 0,
    expanded = 0;
  const bound = (kind: "compressed" | "expanded", limit: number) =>
    new Transform({
      transform(chunk, _encoding, callback) {
        const size =
          kind === "compressed"
            ? (compressed += chunk.length)
            : (expanded += chunk.length);
        callback(
          size > limit
            ? Error("Dependency archive exceeds inspection bounds")
            : null,
          chunk,
        );
      },
    });
  parser.on("entry", (entry) => {
    if (++entries > 20000) {
      stop(Error("Dependency archive exceeds entry bounds"));
      entry.resume();
      return;
    }
    const name = String(entry.path).replace(/^\.\//, "");
    if (!["package.json", "package-lock.json", "bun.lock"].includes(name)) {
      entry.resume();
      return;
    }
    if (
      seen.has(name) ||
      !["File", "OldFile"].includes(entry.type) ||
      entry.size > (name === "package.json" ? 262144 : 4194304)
    ) {
      stop(
        Error("Invalid, linked, duplicate or oversized dependency manifest"),
      );
      entry.resume();
      return;
    }
    seen.add(name);
    const chunks: Buffer[] = [];
    entry.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    entry.on("end", () => {
      files[name] = Buffer.concat(chunks).toString("utf8");
    });
  });
  const timer = setTimeout(abort, 20000);
  timer.unref();
  try {
    await pipeline(
      stream,
      bound("compressed", 256 * 1024 * 1024),
      createGunzip(),
      bound("expanded", 512 * 1024 * 1024),
      parser,
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
  return files;
}
export async function readDependencyArchive(
  project: any,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const ai = String(project.aiProjectId),
    checkpoint = project.lastCheckpointId || null;
  if (!checkpoint && !project.checkpointGeneration)
    throw Error("Save a build/checkpoint before auditing dependencies");
  const artifact = checkpoint
    ? await getVerifiedRestoreArtifact(project.userId, ai, checkpoint)
    : null;
  const archive =
    artifact?.file ||
    createStorage()
      .bucket(getProjectsBucketName())
      .file(sourceObjectPaths(project.userId, ai, checkpoint).archive);
  const [metadata] = await archive.getMetadata();
  signal?.throwIfAborted();
  const generation =
    artifact?.generation || String(project.checkpointGeneration || "");
  if (generation && String(metadata.generation) !== generation)
    throw Error("Dependency source generation changed");
  if (
    !Number.isSafeInteger(Number(metadata.size)) ||
    Number(metadata.size) <= 0 ||
    Number(metadata.size) > 256 * 1024 * 1024
  )
    throw Error("Dependency source exceeds inspection bounds");
  return dependencyArchiveFiles(
    createStorage()
      .bucket(getProjectsBucketName())
      .file(archive.name, { generation: metadata.generation })
      .createReadStream(),
    signal,
  );
}
