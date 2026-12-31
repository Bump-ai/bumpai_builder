import { createRequire } from "node:module";
import ts from "typescript";
import type {
  DependencyIssue,
  ProjectDependency,
} from "../../../src/types/app-security.js";
import { redactSecurityText } from "./analysis.js";
const semver = createRequire(import.meta.url)("semver") as {
  valid: (v: unknown) => string | null;
  validRange: (v: string) => string | null;
  satisfies: (
    v: string,
    r: string,
    o?: { includePrerelease: boolean },
  ) => boolean;
};
const publicScopes = new Set([
  "@radix-ui",
  "@tanstack",
  "@tailwindcss",
  "@hookform",
  "@types",
  "@vitejs",
  "@esbuild",
  "@babel",
  "@rollup",
  "@swc",
  "@floating-ui",
  "@remix-run",
  "@eslint",
  "@eslint-community",
  "@jridgewell",
  "@nodelib",
  "@npmcli",
  "@pkgjs",
  "@csstools",
  "@vitest",
  "@testing-library",
  "@supabase",
]);
const packageName = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length <= 214 &&
  /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(v);
const json = (text: string) => {
  const v = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw Error("Invalid dependency manifest");
  return v;
};

function bunLockInventory(text: string, npmLock?: string) {
  const parsed = ts.parseConfigFileTextToJson("bun.lock", text);
  const lock = parsed.config;
  if (parsed.error || ![1, 2].includes(lock?.lockfileVersion) ||
      !lock.workspaces?.[""] || !lock.packages ||
      Array.isArray(lock.packages) || typeof lock.packages !== "object") {
    throw Error("Invalid or unsupported saved Bun lockfile");
  }
  const entries = Object.entries(lock.packages);
  if (entries.length > 5000) throw Error("Dependency tree exceeds its bound");

  // Imported npm locks can establish registry provenance for matching rows.
  // A blank Bun registry field alone cannot distinguish a custom registry.
  const provenance = new Map<string, string>();
  if (npmLock) {
    const npm = json(npmLock);
    const rows = Object.entries(npm.packages || {});
    if (rows.length > 5000) throw Error("Dependency tree exceeds its bound");
    for (const [location, value] of rows) {
      const row = value as { version?: string; integrity?: string; resolved?: string };
      const name = location.split("node_modules/").at(-1);
      if (packageName(name) && row?.resolved && row.version && row.integrity) {
        provenance.set(JSON.stringify([name, row.version, row.integrity]), row.resolved);
      }
    }
  }
  const root = lock.workspaces[""];
  const packages: Record<string, unknown> = { "": root };
  let excluded = false;
  for (const [index, [slot, row]] of entries.entries()) {
    if (!Array.isArray(row) || typeof row[0] !== "string") {
      excluded = true;
      continue;
    }
    const separator = row[0].lastIndexOf("@");
    const name = row[0].slice(0, separator);
    const version = row[0].slice(separator + 1);
    if (!packageName(name) || !semver.valid(version) ||
        (slot !== name && !slot.endsWith("/" + name))) {
      excluded = true;
      continue;
    }
    const resolved = row[1] || provenance.get(JSON.stringify([name, version, row[3]]));
    const direct = slot === name;
    const location = direct ? `node_modules/${name}` : `node_modules/.bun-${index}/node_modules/${name}`;
    packages[location] = {
      version, resolved, integrity: row[3],
      dev: direct && Object.hasOwn(root.devDependencies || {}, name) &&
        !Object.hasOwn(root.dependencies || {}, name) &&
        !Object.hasOwn(root.optionalDependencies || {}, name) &&
        !Object.hasOwn(root.peerDependencies || {}, name),
    };
  }
  return { lockfileVersion: 3, packages, excluded };
}

export function dependencyInventory(files: Record<string, string>) {
  if (!files["package.json"]) throw Error("The saved app has no package.json");
  if (
    Buffer.byteLength(files["package.json"]) > 262144 ||
    Buffer.byteLength(files["package-lock.json"] || "") > 4194304 ||
    Buffer.byteLength(files["bun.lock"] || "") > 4194304
  )
    throw Error("Dependency manifest exceeds its bound");
  const manifest = json(files["package.json"]),
    direct = new Set(
      Object.keys({
        ...manifest.peerDependencies,
        ...manifest.optionalDependencies,
        ...manifest.dependencies,
      }),
    ),
    packages: ProjectDependency[] = [],
    limitations: string[] = [];
  const declared = {
    ...manifest.devDependencies,
    ...manifest.peerDependencies,
    ...manifest.optionalDependencies,
    ...manifest.dependencies,
  };
  for (const entries of [
    manifest.dependencies,
    manifest.devDependencies,
    manifest.optionalDependencies,
    manifest.peerDependencies,
  ])
    if (
      entries !== undefined &&
      (!entries ||
        typeof entries !== "object" ||
        Array.isArray(entries) ||
        Object.entries(entries).some(
          ([name, spec]) =>
            !packageName(name) ||
            typeof spec !== "string" ||
            spec.length > 2000,
        ))
    )
      throw Error("Invalid declared dependency entries");
  if (Object.keys(declared).length > 1000)
    throw Error("Too many declared dependencies");
  const bunProject = typeof manifest.packageManager === "string" && manifest.packageManager.startsWith("bun@");
  const lockText = files[bunProject ? "bun.lock" : "package-lock.json"];
  if (!lockText) {
    limitations.push(
      bunProject
        ? "No saved Bun lockfile is available. Declared dependencies are listed and installed versions are unverified."
        : "No saved npm lockfile is available. Declared dependencies are listed, but installed versions and transitive advisories are unverified.",
    );
    for (const name of Object.keys(declared).filter(packageName))
      packages.push({
        name,
        version: "Unresolved",
        scope: direct.has(name) ? "runtime" : "development",
        direct: true,
        checked: false,
        issues: [],
      });
    return { packages, limitations, payload: {} as Record<string, string[]> };
  }
  const lock = bunProject ? bunLockInventory(lockText, files["package-lock.json"]) : json(lockText);
  if (bunProject && lock.excluded)
    limitations.push("Unsupported Bun workspace, alias or non-registry entries were excluded.");
  if (
    ![2, 3].includes(lock.lockfileVersion) ||
    !lock.packages ||
    Array.isArray(lock.packages) ||
    typeof lock.packages !== "object"
  )
    throw Error("Only saved npm lockfile versions 2 and 3 are supported");
  if (Object.keys(lock.packages).length > 5000)
    throw Error("Dependency tree exceeds its bound");
  const normalized = (value: unknown) =>
    JSON.stringify(
      Object.entries(value || {}).sort(([a], [b]) => a.localeCompare(b)),
    );
  const root = lock.packages[""];
  if (
    !root ||
    normalized(root.dependencies) !== normalized(manifest.dependencies) ||
    normalized(root.devDependencies) !== normalized(manifest.devDependencies) ||
    normalized(root.optionalDependencies) !==
      normalized(manifest.optionalDependencies) ||
    normalized(root.peerDependencies) !== normalized(manifest.peerDependencies)
  )
    throw Error("Saved package.json and lockfile declarations do not match");
  const seen = new Map<string, ProjectDependency>();
  for (const [location, row] of Object.entries(lock.packages) as [
    string,
    any,
  ][]) {
    if (location === "") continue;
    const name = location.split("node_modules/").at(-1);
    if (
      !location.startsWith("node_modules/") ||
      location.split("/").some((p) => p === ".." || p === ".") ||
      !packageName(name) ||
      !row ||
      typeof row !== "object"
    ) {
      limitations.push("Unsupported workspace or package entry was excluded.");
      continue;
    }
    const version = semver.valid(row.version) || "Unresolved";
    let publicRegistry = false;
    try {
      const url = new URL(row.resolved);
      publicRegistry =
        url.protocol === "https:" &&
        url.hostname === "registry.npmjs.org" &&
        !url.port &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        decodeURIComponent(url.pathname).startsWith(`/${name}/-/`);
    } catch {}
    const publicScope =
      !name.startsWith("@") || publicScopes.has(name.split("/")[0]);
    const checked =
      publicRegistry &&
      publicScope &&
      version !== "Unresolved" &&
      !row.link &&
      !row.private &&
      (!row.name || row.name === name) &&
      typeof row.integrity === "string" &&
      /^sha(?:256|384|512)-/.test(row.integrity);
    const key = name + "@" + version,
      old = seen.get(key);
    const scope = row.dev === true ? "development" : "runtime";
    const isDirect =
      location === `node_modules/${name}` && Object.hasOwn(declared, name);
    if (old) {
      old.direct ||= isDirect;
      old.checked &&= checked;
      if (scope === "runtime") old.scope = "runtime";
    } else
      seen.set(key, {
        name,
        version,
        scope,
        direct: isDirect,
        checked,
        issues: [],
      });
  }
  packages.push(...seen.values());
  for (const name of Object.keys(declared).filter(packageName))
    if (!packages.some((p) => p.name === name && p.direct))
      packages.push({
        name,
        version: "Unresolved",
        scope: direct.has(name) ? "runtime" : "development",
        direct: true,
        checked: false,
        issues: [],
      });
  if (packages.length > 3000)
    throw Error("Dependency inventory exceeds its bound");
  if (packages.some((p) => !p.checked))
    limitations.push(
      "Private, Git/local/aliased, unresolved, non-public-registry and unknown-scope packages are unverified and are never sent to the advisory service. Only recognized public scopes are queried.",
    );
  const payload: Record<string, string[]> = Object.create(null);
  for (const p of packages)
    if (p.checked) {
      payload[p.name] ??= [];
      if (!payload[p.name].includes(p.version)) payload[p.name].push(p.version);
    }
  return { packages, limitations: [...new Set(limitations)], payload };
}
export function applyDependencyAdvisories(
  packages: ProjectDependency[],
  response: unknown,
) {
  if (!response || typeof response !== "object" || Array.isArray(response))
    throw Error("Invalid advisory response");
  const map = response as Record<string, unknown>;
  let definitions = 0,
    matches = 0;
  for (const [name, rows] of Object.entries(map)) {
    if (
      !packageName(name) ||
      !packages.some((p) => p.checked && p.name === name) ||
      !Array.isArray(rows) ||
      rows.length > 200
    )
      throw Error("Invalid advisory package response");
    for (const advisory of rows) {
      if (++definitions > 500) throw Error("Advisory report exceeds its bound");
      const a = advisory as any;
      if (
        !a ||
        (a.name !== undefined && a.name !== name) ||
        !["critical", "high", "moderate", "low", "info"].includes(a.severity) ||
        typeof a.title !== "string" ||
        a.title.length > 2000 ||
        typeof a.vulnerable_versions !== "string" ||
        a.vulnerable_versions.length > 2000 ||
        !semver.validRange(a.vulnerable_versions) ||
        !(
          (typeof a.id === "number" && Number.isSafeInteger(a.id)) ||
          (typeof a.id === "string" && /^[\w-]{1,100}$/.test(a.id))
        )
      )
        throw Error("Invalid advisory definition");
      let url: string | undefined;
      try {
        const parsed = new URL(a.url);
        if (
          parsed.protocol === "https:" &&
          ["github.com", "www.npmjs.com", "npmjs.com", "nvd.nist.gov"].includes(
            parsed.hostname,
          ) &&
          !parsed.username &&
          !parsed.password
        )
          url = parsed.href;
      } catch {}
      const issue: DependencyIssue = {
        id: String(a.id),
        title: redactSecurityText(a.title).slice(0, 300),
        severity: a.severity,
        range: a.vulnerable_versions,
        ...(url ? { url } : {}),
      };
      for (const p of packages)
        if (
          p.checked &&
          p.name === name &&
          semver.satisfies(p.version, a.vulnerable_versions, {
            includePrerelease: true,
          }) &&
          !p.issues.some((x) => x.id === issue.id)
        ) {
          if (++matches > 2000)
            throw Error("Advisory report exceeds its bound");
          p.issues.push(issue);
        }
    }
  }
  if (Buffer.byteLength(JSON.stringify(packages)) > 2 * 1024 * 1024)
    throw Error("Advisory report exceeds its bound");
  return packages.sort(
    (a, b) =>
      dependencySeverityRank(a) - dependencySeverityRank(b) ||
      a.name.localeCompare(b.name) ||
      a.version.localeCompare(b.version),
  );
}
const ranks = { critical: 0, high: 1, moderate: 2, low: 3, info: 4 };
export const dependencySeverityRank = (p: ProjectDependency) =>
  Math.min(5, ...p.issues.map((i) => ranks[i.severity]));
export async function publicDependencyAdvisories(
  payload: Record<string, string[]>,
  signal?: AbortSignal,
) {
  if (!Object.keys(payload).length) return {};
  const response = await fetch(
    "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
    },
  );
  if (!response.ok)
    throw Error("The public npm advisory service is unavailable. Retry later.");
  if (Number(response.headers.get("content-length")) > 2 * 1024 * 1024)
    throw Error("Advisory response exceeds its bound");
  const reader = response.body?.getReader();
  if (!reader) throw Error("Empty advisory response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 2 * 1024 * 1024)
        throw Error("Advisory response exceeds its bound");
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
