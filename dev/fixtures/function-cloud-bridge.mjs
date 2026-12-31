// Disposable networkless-container fixture: the broker and worker share loopback.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
const oversized = process.argv.includes("--oversized");
const capability = "fixture-capability-not-a-real-platform-token";
const secrets = Object.fromEntries(
  Array.from({ length: 20 }, (_, index) => [
    `SECRET_${index}`,
    "\u0001".repeat(4096),
  ]),
);
const bootstrap = JSON.stringify({
  source:
    "export default async(input,ctx)=>({count:Object.keys(ctx.secrets).length,length:ctx.secrets.SECRET_0.length,inputLength:input.length})",
  input: "\\".repeat(32000),
  identity: null,
  secrets,
  ...(oversized ? { padding: "x".repeat(1_100_000) } : {}),
});
assert.ok(Buffer.byteLength(bootstrap) > 280000);
let result;
const server = createServer(async (req, res) => {
  assert.equal(req.headers.authorization, `Bearer ${capability}`);
  res.setHeader("content-type", "application/json");
  if (req.url === "/fixture/bootstrap") {
    res.end(bootstrap);
    return;
  }
  if (req.url === "/fixture/result") {
    let body = "";
    for await (const chunk of req) body += chunk;
    result = JSON.parse(body);
    res.end('{"accepted":true}');
    return;
  }
  res.statusCode = 404;
  res.end("{}");
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const child = spawn(process.execPath, ["/runtime/cloud-bridge.mjs"], {
  stdio: "ignore",
  env: {
    PATH: process.env.PATH,
    NODE_ENV: "production",
    BUMP_FUNCTION_BROKER: `http://127.0.0.1:${server.address().port}`,
    BUMP_FUNCTION_INVOCATION: "fixture",
    BUMP_FUNCTION_CAPABILITY: capability,
  },
});
const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
try {
  const [code] = await once(child, "exit");
  assert.equal(code, oversized ? 1 : 0);
  assert.equal(result.failed, oversized);
  if (!oversized)
    assert.deepEqual(result.value, {
      count: 20,
      length: 4096,
      inputLength: 32000,
    });
  console.log(
    JSON.stringify({
      passed: true,
      oversized,
      bootstrapBytes: Buffer.byteLength(bootstrap),
    }),
  );
} finally {
  clearTimeout(timer);
  server.close();
  child.kill("SIGKILL");
}
