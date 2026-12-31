// Runs only inside a disposable isolated container. It contains no platform credentials.
import readline from "node:readline";
const lines = readline.createInterface({ input: process.stdin });
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const pending = new Map();
let initialized = false,
  sequence = 0,
  logs = 0;
const redact = (text) =>
  String(text)
    .replace(/Bearer\s+[\w.~-]+/gi, "Bearer [redacted]")
    .replace(/\b[\w-]{43}\b/g, "[redacted]")
    .slice(0, 2000);
const log = (...values) => {
  if (logs++ < 20)
    write({
      type: "log",
      message: redact(
        values
          .map((value) =>
            typeof value === "string" ? value : JSON.stringify(value),
          )
          .join(" "),
      ),
    });
};
console.log = log;
console.info = log;
console.warn = log;
console.error = log;
console.debug = log;
function data(query) {
  if (sequence >= 20)
    throw new Error("At most 20 data calls are allowed per invocation.");
  const id = String(sequence++);
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    write({ type: "data", id, query });
  });
}
lines.on("line", async (line) => {
  try {
    const message = JSON.parse(line);
    if (message.type === "reply") {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      message.error
        ? entry.reject(new Error(message.error))
        : entry.resolve(message.value);
      return;
    }
    if (initialized || message.type !== "start") return;
    initialized = true;
    const module = await import(
      `data:text/javascript;base64,${Buffer.from(message.source).toString("base64")}`
    );
    if (typeof module.default !== "function")
      throw new Error("Export a default async function.");
    const value = await module.default(
      message.input,
      Object.freeze({
        identity: message.identity || null,
        data,
        log,
        secrets: Object.freeze(message.secrets || {}),
      }),
    );
    const result = JSON.stringify(value ?? null);
    if (Buffer.byteLength(result) > 65_536)
      throw new Error("Function result exceeds 64 KB.");
    write({ type: "result", value: JSON.parse(result) });
    process.exit(0);
  } catch {
    write({
      type: "failure",
      error: "The function failed. Check its code, permissions and input.",
    });
    process.exit(1);
  }
});
