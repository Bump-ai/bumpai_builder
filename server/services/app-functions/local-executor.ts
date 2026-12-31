import { spawn, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";
import { isLocalMode } from "../../local/config.js";
import { AppDatabaseError } from "../app-database/config.js";
const exec = promisify(execFile);
export type FunctionBroker = (
  query: unknown,
  operation: string,
) => Promise<unknown>;
export type FunctionExecution = {
  value: unknown;
  logs: Array<{ at: string; message: string }>;
  durationMs: number;
};
export async function executeLocalFunction(
  source: string,
  input: unknown,
  identity: { id: string } | null,
  broker: FunctionBroker,
  signal?: AbortSignal,
  timeoutMs = 15_000,
  secrets: Record<string, string> = {},
): Promise<FunctionExecution> {
  if (!isLocalMode())
    throw new AppDatabaseError(
      "Local function execution requires explicit local mode.",
      "APP_FUNCTION_RUNTIME_UNAVAILABLE",
      503,
    );
  if (
    Buffer.byteLength(source) > 32_768 ||
    Buffer.byteLength(JSON.stringify(input ?? null)) > 65_536
  )
    throw new AppDatabaseError(
      "Function source is limited to 32 KB and input to 64 KB.",
    );
  const name = `bump-function-${randomUUID()}`,
    docker = process.env.BUMP_LOCAL_DOCKER_COMMAND || "docker";
  const image =
    process.env.BUMP_LOCAL_FUNCTION_IMAGE ||
    "node:24-bookworm-slim@sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205";
  // Only this maintained worker is mounted. Project/platform sources and env files never enter the container.
  const mount = `type=bind,source=${path.resolve("server/functions/worker.mjs")},target=/worker.mjs,readonly`;
  const started = performance.now(),
    logs: FunctionExecution["logs"] = [];
  let child: ReturnType<typeof spawn> | undefined;
  try {
    return await new Promise<FunctionExecution>((resolve, reject) => {
      let complete = false,
        buffer = "",
        bytes = 0,
        calls = 0,
        inFlight = 0,
        returning = false,
        returned: unknown;
      const seen = new Set<string>();
      const done = (error?: Error, value?: unknown) => {
        if (complete) return;
        complete = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        child?.stdin?.end();
        error
          ? reject(error)
          : resolve({
              value,
              logs,
              durationMs: Math.round(performance.now() - started),
            });
      };
      const abort = () =>
        done(
          new AppDatabaseError(
            "Function execution was cancelled.",
            "APP_FUNCTION_CANCELLED",
            409,
          ),
        );
      const timer = setTimeout(
        () =>
          done(
            new AppDatabaseError(
              "Function execution exceeded its deadline.",
              "APP_FUNCTION_TIMEOUT",
              504,
            ),
          ),
        timeoutMs,
      );
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) {
        abort();
        return;
      }
      child = spawn(
        docker,
        [
          "run",
          "--rm",
          "--interactive",
          "--name",
          name,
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
          mount,
          image,
          "node",
          "--max-old-space-size=64",
          "/worker.mjs",
        ],
        { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
      );
      child.stdin?.on("error", () => {});
      child.on("error", () =>
        done(
          new AppDatabaseError(
            "The isolated function runtime could not start.",
            "APP_FUNCTION_RUNTIME_UNAVAILABLE",
            503,
          ),
        ),
      );
      child.on("close", () => {
        if (!complete && !returning)
          done(
            new AppDatabaseError(
              "The function exited before returning a result.",
              "APP_FUNCTION_EXITED",
            ),
          );
      });
      child.stderr?.on("data", () => {}); // Never relay untrusted stack traces or container paths to a client.
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 512_000) {
          done(
            new AppDatabaseError(
              "Function output exceeded its limit.",
              "APP_FUNCTION_OUTPUT_LIMIT",
            ),
          );
          return;
        }
        buffer += chunk;
        let newline;
        while (!complete && (newline = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          let message: any;
          try {
            message = JSON.parse(line);
          } catch {
            done(
              new AppDatabaseError(
                "The function produced an invalid runtime message.",
              ),
            );
            return;
          }
          if (returning) {
            done(
              new AppDatabaseError(
                "The function sent messages after returning.",
              ),
            );
            return;
          }
          if (message.type === "result") {
            if (
              Buffer.byteLength(JSON.stringify(message.value ?? null)) > 65_536
            ) {
              done(new AppDatabaseError("Function result exceeds 64 KB."));
              return;
            }
            returning = true;
            returned = message.value;
            if (!inFlight) done(undefined, returned);
          } else if (message.type === "failure")
            done(
              new AppDatabaseError(
                "The function failed. Check its code, permissions and input.",
                "APP_FUNCTION_FAILED",
              ),
            );
          else if (message.type === "log") {
            if (!Object.keys(secrets).length && logs.length < 20)
              logs.push({
                at: new Date().toISOString(),
                message: String(message.message)
                  .replace(/Bearer\s+[\w.~-]+/gi, "Bearer [redacted]")
                  .replace(/\b[\w-]{43}\b/g, "[redacted]")
                  .slice(0, 2000),
              });
          } else if (message.type === "data") {
            if (
              ++calls > 20 ||
              typeof message.id !== "string" ||
              !/^\d{1,2}$/.test(message.id) ||
              seen.has(message.id)
            ) {
              done(
                new AppDatabaseError(
                  "Function data-call limit or message identity was violated.",
                ),
              );
              return;
            }
            seen.add(message.id);
            inFlight++;
            // Untrusted stdout is only a request. The trusted broker rechecks every table/action/identity.
            void broker(message.query, message.id)
              .then((value) => {
                if (!complete && !returning)
                  child?.stdin?.write(
                    `${JSON.stringify({ type: "reply", id: message.id, value })}\n`,
                  );
              })
              .catch((error) => {
                if (!complete && !returning)
                  child?.stdin?.write(
                    `${JSON.stringify({ type: "reply", id: message.id, error: error instanceof AppDatabaseError ? error.message : "The data request could not complete." })}\n`,
                  );
              })
              .finally(() => {
                inFlight--;
                if (returning && !inFlight && !complete)
                  done(undefined, returned);
              });
          } else {
            done(
              new AppDatabaseError(
                "The function produced an unsupported runtime message.",
              ),
            );
            return;
          }
        }
      });
      child.stdin?.write(
        `${JSON.stringify({ type: "start", source, input: input ?? null, identity, secrets })}\n`,
      );
    });
  } finally {
    // Disposable containers include any descendants created by untrusted project code.
    await exec(docker, ["rm", "--force", name], {
      windowsHide: true,
      timeout: 10_000,
      maxBuffer: 1024,
    }).catch(() => {});
    child?.kill();
  }
}
