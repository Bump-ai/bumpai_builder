import path from "node:path";

const numeric = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const argumentValue = (name) => {
  const prefix = `--${name}=`;
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
};

export const config = {
  host: process.env.MOCK_BUILDER_HOST || "127.0.0.1",
  port: numeric(argumentValue("port") || process.env.MOCK_BUILDER_PORT, 3001),
  timeScale: Math.max(0.01, numeric(argumentValue("time-scale") || process.env.MOCK_BUILDER_TIME_SCALE, 1)),
  dataDir: path.resolve(process.cwd(), process.env.MOCK_BUILDER_DATA_DIR || ".mock-builder-data"),
};

export const scaled = (milliseconds) => Math.max(5, Math.round(milliseconds * config.timeScale));
