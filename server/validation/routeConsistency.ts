export interface RouteSourceFile {
  path: string;
  content: string;
}

export interface MissingNavigationRoute {
  route: string;
  files: string[];
}

export interface PreviewBridgeRepair {
  files: RouteSourceFile[];
  repaired: boolean;
  path?: string;
  content?: string;
}

export interface RouteManifestRepair {
  files: RouteSourceFile[];
  repaired: boolean;
  path?: string;
  content?: string;
}

const SOURCE_EXTENSION = /\.[cm]?[jt]sx?$/i;
const ASSET_EXTENSION = /\.(?:avif|css|gif|ico|jpe?g|json|map|mp3|mp4|pdf|png|svg|webm|webp|woff2?)$/i;
export const BUILDER_PREVIEW_BRIDGE_PATH = "src/components/BuilderPreviewBridge.tsx";
export const APP_ROUTES_PATH = "src/app-routes.ts";

function reactRouterSourceFiles(files: ReadonlyArray<RouteSourceFile>): RouteSourceFile[] | null {
  const sourceFiles = files.filter((file) => SOURCE_EXTENSION.test(file.path));
  const usesReactRouter = sourceFiles.some(
    (file) => /from\s+["']react-router-dom["']/.test(file.content) && /<Routes?\b/.test(file.content),
  );
  return usesReactRouter ? sourceFiles : null;
}

function declaredReactRoutes(files: ReadonlyArray<RouteSourceFile>): string[] {
  const routes = new Set<string>();
  for (const file of files) {
    for (const match of file.content.matchAll(
      /<Route\b[^>]*\bpath\s*=\s*(?:\{\s*)?["'`]([^"'`]+)["'`](?:\s*\})?/g,
    )) {
      const route = normalizeRoute(match[1]);
      if (route && route !== "*" && route !== "/*") routes.add(route);
    }
  }
  return [...routes];
}

function routeManifestFile(files: ReadonlyArray<RouteSourceFile>): RouteSourceFile | undefined {
  return files.find((file) =>
    /(?:^|\/)app-routes\.[cm]?[jt]sx?$/i.test(file.path.replace(/\\/g, "/")),
  );
}

function manifestRoutes(content: string | undefined): { routes: string[]; flat: boolean } | null {
  const manifestBlock = content?.match(/\bAPP_ROUTES\s*=\s*(\[[\s\S]*?\])/);
  if (!manifestBlock) return null;
  const routes = new Set<string>();
  for (const match of manifestBlock[1].matchAll(/["'`](\/(?!\/)[^"'`]*)["'`]/g)) {
    const route = normalizeRoute(match[1]);
    if (route && route !== "*" && route !== "/*") routes.add(route);
  }
  return { routes: [...routes], flat: !/\{[\s\S]*\bpath\s*:/.test(manifestBlock[1]) };
}

export function createCanonicalRouteManifestSource(
  routes: ReadonlyArray<string>,
  filePath = APP_ROUTES_PATH,
): string {
  const suffix = /\.[cm]?tsx?$/i.test(filePath) ? " as const" : "";
  const values = routes.map((route) => `  ${JSON.stringify(route)},`).join("\n");
  return `export const APP_ROUTES = [\n${values ? `${values}\n` : ""}]${suffix};\n`;
}

/**
 * APP_ROUTES is Builder infrastructure derived from the application's actual
 * React Router declarations. Keep valid concrete destinations for parameterized
 * routes, but recreate a missing, malformed, or stale manifest deterministically
 * so a model formatting mistake cannot consume the final repair budget.
 */
export function ensureCanonicalRouteManifest(
  files: ReadonlyArray<RouteSourceFile>,
): RouteManifestRepair {
  const sourceFiles = reactRouterSourceFiles(files);
  if (!sourceFiles) return { files: [...files], repaired: false };

  const declaredRoutes = declaredReactRoutes(sourceFiles);
  const existing = routeManifestFile(sourceFiles);
  const parsed = manifestRoutes(existing?.content);
  const synchronized = Boolean(
    parsed?.flat &&
    declaredRoutes.every((declared) =>
      parsed.routes.some((preview) => previewRouteMatchesDeclaredRoute(declared, preview)),
    ) &&
    parsed.routes.every((preview) =>
      declaredRoutes.some((declared) => previewRouteMatchesDeclaredRoute(declared, preview)),
    ),
  );
  if (synchronized) return { files: [...files], repaired: false };

  const routes = declaredRoutes.map((declared) =>
    parsed?.routes.find((preview) => previewRouteMatchesDeclaredRoute(declared, preview)) ?? declared,
  );
  const path = existing?.path ?? APP_ROUTES_PATH;
  const content = createCanonicalRouteManifestSource(routes, path);
  const repairedFiles = [...files];
  const existingIndex = existing ? files.indexOf(existing) : -1;
  const repairedManifest = { path, content };
  if (existingIndex >= 0) repairedFiles[existingIndex] = repairedManifest;
  else repairedFiles.push(repairedManifest);

  return { files: repairedFiles, repaired: true, path, content };
}

export function createCanonicalPreviewBridgeSource(filePath = BUILDER_PREVIEW_BRIDGE_PATH): string {
  const isTypeScript = /\.[cm]?tsx?$/i.test(filePath);
  const lines = [
    "import { useCallback, useEffect } from 'react';",
    "import { useLocation, useNavigate } from 'react-router-dom';",
    "",
  ];

  if (isTypeScript) {
    lines.push(
      "type BuilderPreviewBridgeProps = {",
      "  routes: readonly string[];",
      "};",
      "",
      "function normalizeRoute(value: unknown): string | null {",
    );
  } else {
    lines.push("function normalizeRoute(value) {");
  }

  lines.push(
    "  if (typeof value !== 'string') return null;",
    "  const trimmed = value.trim();",
    "  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;",
    "  return trimmed;",
    "}",
    "",
    "/**",
    " * Reports route state to the BumpAI Builder and accepts route selections from",
    " * its header. Outside an iframe this component is inert.",
    " */",
    isTypeScript
      ? "export function BuilderPreviewBridge({ routes }: BuilderPreviewBridgeProps) {"
      : "export function BuilderPreviewBridge({ routes }) {",
    "  const location = useLocation();",
    "  const navigate = useNavigate();",
    "  const currentRoute = `${location.pathname}${location.search}${location.hash}`;",
    "",
    "  const reportState = useCallback(() => {",
    "    if (window.parent === window) return;",
    "    window.parent.postMessage(",
    "      {",
    "        source: 'bump-preview',",
    "        type: 'bump:preview-state',",
    "        route: currentRoute,",
    "        routes: [...routes],",
    "      },",
    "      '*',",
    "    );",
    "  }, [currentRoute, routes]);",
    "",
    "  useEffect(() => {",
    "    reportState();",
    "  }, [reportState]);",
    "",
    "  useEffect(() => {",
    isTypeScript
      ? "    const onMessage = (event: MessageEvent) => {"
      : "    const onMessage = (event) => {",
    "      if (event.source !== window.parent) return;",
    isTypeScript
      ? "      const message = event.data as { source?: unknown; type?: unknown; route?: unknown };"
      : "      const message = event.data;",
    "      if (message?.source !== 'bump-builder') return;",
    "",
    "      if (message.type === 'bump:preview-request-state') {",
    "        reportState();",
    "        return;",
    "      }",
    "",
    "      if (message.type === 'bump:preview-navigate') {",
    "        const nextRoute = normalizeRoute(message.route);",
    "        if (nextRoute) navigate(nextRoute);",
    "      }",
    "    };",
    "",
    "    window.addEventListener('message', onMessage);",
    "    return () => window.removeEventListener('message', onMessage);",
    "  }, [navigate, reportState]);",
    "",
    "  return null;",
    "}",
    "",
  );

  return lines.join("\n");
}

export function isValidPreviewBridge(content: string | undefined): boolean {
  return Boolean(
    content?.includes("source: 'bump-preview'") &&
    content.includes("bump:preview-state") &&
    content.includes("bump:preview-navigate"),
  );
}

/**
 * The bridge is Builder infrastructure, not generated application code. Repair
 * it deterministically before compiling so the model cannot waste retries
 * attempting to recreate the postMessage protocol from memory.
 */
export function ensureCanonicalPreviewBridge(
  files: ReadonlyArray<RouteSourceFile>,
): PreviewBridgeRepair {
  const sourceFiles = reactRouterSourceFiles(files);
  if (!sourceFiles) return { files: [...files], repaired: false };

  const bridgeIndex = files.findIndex((file) =>
    /(?:^|\/)components\/BuilderPreviewBridge\.[cm]?[jt]sx?$/i.test(file.path.replace(/\\/g, "/")),
  );
  const existingBridge = bridgeIndex >= 0 ? files[bridgeIndex] : undefined;
  if (isValidPreviewBridge(existingBridge?.content)) {
    return { files: [...files], repaired: false };
  }

  const path = existingBridge?.path ?? BUILDER_PREVIEW_BRIDGE_PATH;
  const content = createCanonicalPreviewBridgeSource(path);
  const repairedFiles = [...files];
  const repairedBridge = { path, content };
  if (bridgeIndex >= 0) repairedFiles[bridgeIndex] = repairedBridge;
  else repairedFiles.push(repairedBridge);

  return { files: repairedFiles, repaired: true, path, content };
}

/**
 * Find internal navigation destinations that do not have a matching React
 * Router declaration. A wildcard 404 route intentionally does not satisfy a
 * link: it is exactly where a dangling link would land.
 */
export function findMissingNavigationRoutes(
  files: ReadonlyArray<RouteSourceFile>,
): MissingNavigationRoute[] {
  const sourceFiles = reactRouterSourceFiles(files);
  if (!sourceFiles) return [];

  const declaredRoutes = new Set<string>();
  const navigationTargets = new Map<string, Set<string>>();

  for (const file of sourceFiles) {
    for (const match of file.content.matchAll(
      /<Route\b[^>]*\bpath\s*=\s*(?:\{\s*)?["'`]([^"'`]+)["'`](?:\s*\})?/g,
    )) {
      const route = normalizeRoute(match[1]);
      if (route && route !== "*" && route !== "/*") declaredRoutes.add(route);
    }

    const destinationPatterns = [
      /\b(?:to|href)\s*=\s*(?:\{\s*)?["'`]([^"'`]+)["'`](?:\s*\})?/g,
      /\b(?:path|to|href)\s*:\s*["'`]([^"'`]+)["'`]/g,
      /\bnavigate\s*\(\s*["'`]([^"'`]+)["'`]/g,
    ];

    for (const pattern of destinationPatterns) {
      for (const match of file.content.matchAll(pattern)) {
        const route = normalizeNavigationTarget(match[1]);
        if (!route) continue;
        const references = navigationTargets.get(route) ?? new Set<string>();
        references.add(file.path);
        navigationTargets.set(route, references);
      }
    }
  }

  return [...navigationTargets.entries()]
    .filter(([target]) => ![...declaredRoutes].some((declared) => routeMatches(declared, target)))
    .map(([route, sourcePaths]) => ({ route, files: [...sourcePaths].sort() }))
    .sort((left, right) => left.route.localeCompare(right.route));
}

/**
 * Validate the Builder-preview contract supplied by the React/Vite template.
 * The runtime bridge is the authoritative source for the route bar because the
 * production file-tree event intentionally contains paths, not source bodies.
 */
export function findPreviewRouteContractIssues(
  files: ReadonlyArray<RouteSourceFile>,
): string[] {
  const sourceFiles = reactRouterSourceFiles(files);
  if (!sourceFiles) return [];

  const issues: string[] = [];
  const declaredRoutes = new Set(declaredReactRoutes(sourceFiles));

  const manifest = routeManifestFile(sourceFiles);
  const manifestBlock = manifest?.content.match(/\bAPP_ROUTES\s*=\s*(\[[\s\S]*?\])/);
  const manifestRoutes = new Set<string>();

  if (!manifest || !manifestBlock) {
    issues.push("Create src/app-routes.ts and export APP_ROUTES as a flat string array.");
  } else {
    if (/\{[\s\S]*\bpath\s*:/.test(manifestBlock[1])) {
      issues.push("APP_ROUTES must be a flat string array, not route objects.");
    }
    for (const match of manifestBlock[1].matchAll(/["'`](\/(?!\/)[^"'`]*)["'`]/g)) {
      const route = normalizeRoute(match[1]);
      if (route && route !== "*" && route !== "/*") manifestRoutes.add(route);
    }

    const missingFromManifest = [...declaredRoutes].filter(
      (declaredRoute) =>
        ![...manifestRoutes].some((manifestRoute) =>
          previewRouteMatchesDeclaredRoute(declaredRoute, manifestRoute),
        ),
    );
    const missingFromRouter = [...manifestRoutes].filter(
      (manifestRoute) =>
        ![...declaredRoutes].some((declaredRoute) =>
          previewRouteMatchesDeclaredRoute(declaredRoute, manifestRoute),
        ),
    );
    if (missingFromManifest.length > 0) {
      issues.push(`Add declared routes to APP_ROUTES: ${missingFromManifest.join(", ")}.`);
    }
    if (missingFromRouter.length > 0) {
      issues.push(`Remove routes not declared by <Route> from APP_ROUTES: ${missingFromRouter.join(", ")}.`);
    }
  }

  const bridgeSource = sourceFiles.find((file) =>
    /(?:^|\/)components\/BuilderPreviewBridge\.[cm]?[jt]sx?$/i.test(file.path.replace(/\\/g, "/")),
  );
  if (!isValidPreviewBridge(bridgeSource?.content)) {
    issues.push("Restore src/components/BuilderPreviewBridge.tsx from the React/Vite template.");
  }

  const bridgeMounted = sourceFiles.some((file) =>
    /<BuilderPreviewBridge\b[^>]*\broutes\s*=\s*\{\s*APP_ROUTES\s*\}/.test(file.content),
  );
  if (!bridgeMounted) {
    issues.push("Mount <BuilderPreviewBridge routes={APP_ROUTES} /> inside HashRouter.");
  }

  return issues;
}

function normalizeNavigationTarget(value: string): string | null {
  const trimmed = value.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/api/") ||
    ASSET_EXTENSION.test(trimmed.split(/[?#]/, 1)[0])
  ) {
    return null;
  }

  return normalizeRoute(trimmed.replace(/\$\{[^}]+\}/g, ":dynamic"));
}

function normalizeRoute(value: string): string | null {
  const path = value.trim().split(/[?#]/, 1)[0];
  if (!path.startsWith("/")) return null;
  return path.replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/";
}

/**
 * APP_ROUTES contains destinations the preview route selector can actually
 * navigate to. A declared parameterized route may therefore be represented by
 * either the same route pattern or a concrete destination using that pattern.
 */
function previewRouteMatchesDeclaredRoute(declared: string, preview: string): boolean {
  if (declared === preview) return true;

  const declaredParts = declared.split("/").filter(Boolean);
  const previewParts = preview.split("/").filter(Boolean);
  if (declaredParts.length !== previewParts.length) return false;

  return declaredParts.every((declaredPart, index) => {
    if (declaredPart === "*") return true;
    if (declaredPart.startsWith(":")) return !previewParts[index].startsWith(":");
    return declaredPart === previewParts[index];
  });
}

function routeMatches(declared: string, target: string): boolean {
  const declaredParts = declared.split("/").filter(Boolean);
  const targetParts = target.split("/").filter(Boolean);

  for (let index = 0; index < declaredParts.length; index += 1) {
    const declaredPart = declaredParts[index];
    const targetPart = targetParts[index];
    if (declaredPart === "*") return true;
    if (targetPart === undefined) return false;
    if (declaredPart.startsWith(":") || targetPart.startsWith(":")) continue;
    if (declaredPart !== targetPart) return false;
  }

  return declaredParts.length === targetParts.length;
}
