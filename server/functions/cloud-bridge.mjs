// One disposable pod per invocation. The only credential is a short-lived invocation capability.
import { spawn } from "node:child_process";
const base = process.env.BUMP_FUNCTION_BROKER,
  id = process.env.BUMP_FUNCTION_INVOCATION,
  token = process.env.BUMP_FUNCTION_CAPABILITY;
if (!base || !id || !token) process.exit(1);
async function api(action, body) {
  const response = await fetch(`${base}/${id}/${action}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(7000),
    redirect: "error",
  });
  if (!response.body) throw new Error("No broker response");
  const reader = response.body.getReader();
  let bytes = 0;
  const chunks = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      // Source + input + twenty 4 KiB secrets can exceed 280 KB after JSON
      // escaping. Keep the full valid bootstrap envelope bounded at 1 MiB.
      if (bytes > 1_048_576)
        throw new Error("Broker response exceeded its limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!response.ok)
    throw new Error(value.error || "The broker request failed.");
  return value;
}
let child,
  ended = false,
  returning = false,
  buffer = "",
  bytes = 0,
  calls = 0,
  logs = 0,
  inFlight = 0,
  result;
const ids = new Set();
const finish = async (failed, value) => {
  if (ended) return;
  ended = true;
  clearTimeout(timer);
  try {
    await api("result", { failed, value });
  } catch {
  } finally {
    child?.kill("SIGKILL");
    process.exit(failed ? 1 : 0);
  }
};
const timer = setTimeout(() => void finish(true), 15_000);
try {
  const bootstrap = await api("bootstrap");
  child = spawn(
    process.execPath,
    ["--max-old-space-size=64", "/runtime/worker.mjs"],
    {
      stdio: ["pipe", "pipe", "ignore"],
      env: { PATH: process.env.PATH, NODE_ENV: "production" },
    },
  );
  child.stdin.on("error", () => {});
  child.on("error", () => void finish(true));
  child.on("close", () => {
    if (!ended && !returning) void finish(true);
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    bytes += Buffer.byteLength(chunk);
    if (bytes > 512_000) {
      void finish(true);
      return;
    }
    buffer += chunk;
    let newline;
    while (!ended && (newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        void finish(true);
        return;
      }
      if (returning) {
        void finish(true);
        return;
      }
      if (message.type === "result") {
        returning = true;
        result = message.value;
        if (Buffer.byteLength(JSON.stringify(result ?? null)) > 65536) {
          void finish(true);
          return;
        }
        if (!inFlight) void finish(false, result);
      } else if (message.type === "failure") {
        void finish(true);
        return;
      } else if (message.type === "log") {
        if (logs++ < 20) {
          inFlight++;
          void api("log", { message: String(message.message).slice(0, 2000) })
            .catch(() => {})
            .finally(() => {
              inFlight--;
              if (returning && !inFlight && !ended) void finish(false, result);
            });
        }
      } else if (message.type === "data") {
        if (
          ++calls > 20 ||
          typeof message.id !== "string" ||
          !/^(?:[0-9]|1[0-9])$/.test(message.id) ||
          ids.has(message.id)
        ) {
          void finish(true);
          return;
        }
        ids.add(message.id);
        inFlight++;
        void api("data", { operation: message.id, query: message.query })
          .then((value) => {
            if (!ended && !returning)
              child.stdin.write(
                `${JSON.stringify({ type: "reply", id: message.id, value })}\n`,
              );
          })
          .catch((error) => {
            if (!ended && !returning)
              child.stdin.write(
                `${JSON.stringify({ type: "reply", id: message.id, error: error.message })}\n`,
              );
          })
          .finally(() => {
            inFlight--;
            if (returning && !inFlight && !ended) void finish(false, result);
          });
      } else {
        void finish(true);
        return;
      }
    }
  });
  child.stdin.write(`${JSON.stringify({ type: "start", ...bootstrap })}\n`);
} catch {
  void finish(true);
}
