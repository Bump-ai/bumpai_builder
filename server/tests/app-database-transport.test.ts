import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";

async function client(kind: "database" | "auth", fetcher: any) {
  const file =
    kind === "database"
      ? "../services/app-database/client-template.ts.txt"
      : "../services/app-auth/template/client.ts.txt";
  const code = ts.transpileModule(
    await readFile(new URL(file, import.meta.url), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  const exports: any = {};
  const store = new Map<string, string>();
  const context = vm.createContext({
    exports,
    require: () => ({
      databaseConfig: { projectId: "fixture", origin: "http://localhost" },
      authConfig: { projectId: "fixture", origin: "http://localhost" },
    }),
    fetch: fetcher,
    AbortController,
    DOMException,
    URL,
    URLSearchParams,
    TextEncoder,
    crypto: globalThis.crypto,
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
    setTimeout: (fn: any, ms: number) => setTimeout(fn, Math.min(ms, 10)),
    clearTimeout,
    location: { href: "http://localhost/", origin: "http://localhost" },
    window: {},
    history: { replaceState() {} },
    sessionStorage: { getItem: () => null },
  });
  vm.runInContext(code, context);
  return exports;
}
const response = (
  status = 200,
  body: any = { rows: [{ id: "saved" }], rowCount: 1 },
) => ({ ok: status < 400, status, json: async () => body });

test("database safe reads retry once, HTTP denials never retry and writes never replay", async () => {
  let calls = 0;
  let sdk = await client("database", async () => {
    if (++calls === 1) throw new TypeError("transport");
    return response();
  });
  assert.equal((await sdk.database.select("notes")).rowCount, 1);
  assert.equal(calls, 2);
  calls = 0;
  sdk = await client("database", async () => {
    calls++;
    return response(403, { error: "Denied", code: "DENIED" });
  });
  await assert.rejects(
    sdk.database.select("notes"),
    (e: any) => e.status === 403 && !e.outcomeUncertain,
  );
  assert.equal(calls, 1);
  calls = 0;
  sdk = await client("database", async () => {
    calls++;
    throw new TypeError("lost response");
  });
  await assert.rejects(
    sdk.database.insert("notes", { body: "x" }),
    (e: any) => e.outcomeUncertain && e.code === "APP_DATABASE_WRITE_UNCERTAIN",
  );
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(
    sdk.database.transaction([], "same-action-key-123"),
    (e: any) => e.outcomeUncertain,
  );
  assert.equal(calls, 1);
});
test("database deadlines cover a stalled response body and cancellation reaches fetch", async () => {
  let calls = 0;
  let signal: AbortSignal;
  const sdk = await client("database", async (_url: any, options: any) => {
    calls++;
    signal = options.signal;
    return { ...response(), json: () => new Promise(() => {}) };
  });
  await assert.rejects(
    sdk.database.select("notes", {}, { timeoutMs: 2 }),
    (e: any) => e.code === "APP_DATABASE_NETWORK_ERROR",
  );
  assert.equal(calls, 2);
  assert.ok(signal!.aborted);
  const abort = new AbortController();
  const pending = sdk.database.insert(
    "notes",
    { body: "x" },
    { signal: abort.signal, timeoutMs: 20 },
  );
  abort.abort();
  await assert.rejects(pending, (e: any) => e.outcomeUncertain);
  assert.ok(signal!.aborted);
  const before = calls;
  await assert.rejects(
    sdk.database.select("notes", {}, { signal: abort.signal }),
    { name: "AbortError" },
  );
  assert.equal(calls, before);
});
test("auth config/session reads have bounded retries; account writes have uncertain outcomes and no replay", async () => {
  let calls = 0;
  let sdk = await client("auth", async () => {
    if (++calls === 1) throw new TypeError("transport");
    return response(200, { methods: ["email"] });
  });
  assert.equal((await sdk.request("config")).methods[0], "email");
  assert.equal(calls, 2);
  calls = 0;
  sdk = await client("auth", async () => {
    calls++;
    throw new TypeError("lost");
  });
  await assert.rejects(
    sdk.signIn("test@example.test", "not-a-real-password"),
    (e: any) => e.outcomeUncertain,
  );
  assert.equal(calls, 1);
  calls = 0;
  sdk = await client("auth", async () => {
    calls++;
    return response(401, { error: "Denied" });
  });
  await assert.rejects(sdk.request("session"), /Denied/);
  assert.equal(calls, 1);
  calls = 0;
  sdk = await client("auth", async () => {
    calls++;
    return { ...response(), json: () => new Promise(() => {}) };
  });
  await assert.rejects(
    sdk.request("session", {}, { timeoutMs: 2 }),
    /Could not reach/,
  );
  assert.equal(calls, 2);
});
