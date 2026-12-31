import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";

const root = process.cwd();
const argumentValue = (name) => {
  const prefix = `--${name}=`;
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
};
const mockPort = argumentValue("mock-port") || process.env.MOCK_BUILDER_PORT || "3001";
const nextDevPort = argumentValue("port") || process.env.NEXT_DEV_PORT || "3000";
const timeScale = argumentValue("time-scale") || process.env.MOCK_BUILDER_TIME_SCALE || "1";
const mockHost = process.env.MOCK_BUILDER_HOST || "127.0.0.1";
const mockHttpUrl = `http://${mockHost}:${mockPort}`;
const mockSocketUrl = `ws://${mockHost}:${mockPort}/builder`;
const environment = {
  ...process.env,
  NEXT_DIST_DIR: process.env.NEXT_DIST_DIR || `.next-mock-${nextDevPort}`,
  MOCK_BUILDER_PORT: mockPort,
  MOCK_BUILDER_TIME_SCALE: timeScale,
  NEXT_PUBLIC_BUILDER_BACKEND: "server-mock",
  NEXT_PUBLIC_BUILDER_MOCK_URL: process.env.NEXT_PUBLIC_BUILDER_MOCK_URL || mockHttpUrl,
  NEXT_PUBLIC_BUILDER_WS_URL: process.env.NEXT_PUBLIC_BUILDER_WS_URL || mockSocketUrl,
  NEXT_PUBLIC_BUILDER_DEBUG_EVENTS: process.env.NEXT_PUBLIC_BUILDER_DEBUG_EVENTS || "true",
};

const server = spawn(process.execPath, [path.join(root, "mock-server", "index.mjs")], {
  cwd: root,
  env: environment,
  stdio: "inherit",
});

const next = spawn(
  process.execPath,
  [path.join(root, "node_modules", "next", "dist", "bin", "next"), "dev", "-p", nextDevPort],
  {
    cwd: root,
    env: environment,
    stdio: "inherit",
  },
);

let stopping = false;
function stop(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  if (!server.killed) server.kill("SIGTERM");
  if (!next.killed) next.kill("SIGTERM");
  setTimeout(() => process.exit(exitCode), 1000).unref();
}

server.on("exit", (code) => {
  if (!stopping) {
    console.error(`[dev:mock] Mock server exited with code ${code ?? 1}.`);
    stop(code ?? 1);
  }
});

next.on("exit", (code) => {
  if (!stopping) stop(code ?? 0);
});

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
