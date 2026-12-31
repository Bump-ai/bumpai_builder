import type { FileNode } from "@/types";

const NEXT_PAGE_FILE = /(?:^|\/)page\.(?:[cm]?[jt]sx?)$/i;

/** Normalize bridge and file-derived routes to a safe application path. */
export function normalizePreviewRoute(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "/";

  try {
    const url = new URL(trimmed, "https://preview.invalid");
    const pathname = url.pathname.replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/";
    return `${pathname}${url.search}${url.hash}`;
  } catch {
    const path = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
    return path.replace(/\/{2,}/g, "/");
  }
}

export function previewUrlForRoute(previewUrl: string | null | undefined, route: string): string | null {
  if (!previewUrl) return null;
  try {
    const base = new URL(previewUrl);
    const normalizedRoute = normalizePreviewRoute(route);
    // React/Vite previews run HashRouter inside a nested, authenticated
    // preview origin. Keep the server path and query string untouched so the
    // worker still serves the same SPA and the preview token remains valid.
    // The application route belongs in the hash, not in the iframe pathname.
    const routed = new URL(base.toString());
    routed.hash = `#${normalizedRoute}`;
    return routed.toString();
  } catch {
    return previewUrl;
  }
}

/**
 * Derive file-system routes only for frameworks where the filesystem is the
 * router (for example, Next App Router). React/Vite `src/pages/*.tsx` files are
 * ordinary components and must never be presented as URL paths.
 */
export function routesFromFileTree(tree: FileNode[]): string[] {
  const files = flattenFiles(tree);
  const routes = new Set<string>();

  for (const rawPath of files) {
    const path = rawPath.replace(/\\/g, "/").replace(/^\.\//, "");

    if (NEXT_PAGE_FILE.test(path)) {
      const appMatch = path.match(/^(?:src\/)?app\/(.+)$/i);
      if (!appMatch) continue;
      const directory = appMatch[1].replace(/(?:^|\/)page\.(?:[cm]?[jt]sx?)$/i, "");
      const segments = directory
        .split("/")
        .filter(Boolean)
        .filter((segment) => !(segment.startsWith("(") && segment.endsWith(")")))
        .filter((segment) => !segment.startsWith("@"));
      routes.add(normalizePreviewRoute(segments.join("/")));
    }
  }

  return sortPreviewRoutes([...routes]);
}

/** Discover static React Router paths while the preview bridge is still loading. */
export function routesFromProjectFiles(
  files: ReadonlyArray<{ path: string; content?: string }>,
): string[] {
  const routes = new Set<string>();

  for (const file of files) {
    const path = file.path.replaceAll("\\", "/");
    const content = file.content || "";
    if (!content) continue;

    if (/(?:^|\/)(?:app-)?routes?\.[cm]?[jt]sx?$/i.test(path)) {
      for (const match of content.matchAll(/["'](\/(?!\/)[^"'#?]*)["']/g)) {
        if (match[1] !== "/*") routes.add(normalizePreviewRoute(match[1]));
      }
    }

    if (/\.[cm]?[jt]sx?$/i.test(path)) {
      for (const match of content.matchAll(/<Route\b[^>]*\bpath\s*=\s*["']([^"']+)["']/g)) {
        const route = match[1];
        if (route.startsWith("/") && route !== "/*" && route !== "*") {
          routes.add(normalizePreviewRoute(route));
        }
      }
    }
  }

  return sortPreviewRoutes([...routes]);
}

export function sortPreviewRoutes(routes: string[]): string[] {
  return [...new Set(routes.map((route) => normalizePreviewRoute(route).split(/[?#]/, 1)[0]))].sort((a, b) => {
    if (a === "/") return -1;
    if (b === "/") return 1;
    return a.localeCompare(b);
  });
}

/** Match a concrete preview URL against a declared route such as `/post/:id`. */
export function previewRouteMatches(declaredRoute: string, currentRoute: string): boolean {
  const declared = normalizePreviewRoute(declaredRoute).split(/[?#]/, 1)[0];
  const current = normalizePreviewRoute(currentRoute).split(/[?#]/, 1)[0];
  const declaredParts = declared.split("/").filter(Boolean);
  const currentParts = current.split("/").filter(Boolean);

  for (let index = 0; index < declaredParts.length; index += 1) {
    const declaredPart = declaredParts[index];
    const currentPart = currentParts[index];
    if (declaredPart === "*") return true;
    if (currentPart === undefined) return false;
    if (declaredPart.startsWith(":")) continue;
    if (declaredPart !== currentPart) return false;
  }

  return declaredParts.length === currentParts.length;
}

function flattenFiles(nodes: FileNode[]): string[] {
  return nodes.flatMap((node) => (node.type === "file" ? [node.path] : flattenFiles(node.children ?? [])));
}
