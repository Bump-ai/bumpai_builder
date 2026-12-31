import {
  authenticatedBuilderFetch,
  builderApiUrl,
} from "@/lib/api/authenticated-fetch";

const authenticatedImageCache = new Map<string, Promise<string>>();

function isInlineBrowserResource(url: string): boolean {
  return url.startsWith("blob:") || url.startsWith("data:");
}

export function isProtectedBuilderResource(url: string): boolean {
  if (isInlineBrowserResource(url)) return false;
  if (/^\/api\//i.test(url)) return true;

  try {
    const browserOrigin =
      typeof window === "undefined" ? "http://localhost" : window.location.origin;
    const resource = new URL(url, browserOrigin);
    const api = new URL(builderApiUrl("/api/"), browserOrigin);
    return (
      resource.pathname.startsWith("/api/") &&
      (resource.origin === browserOrigin || resource.origin === api.origin)
    );
  } catch {
    return false;
  }
}

export function fetchBuilderResource(
  url: string,
  options: RequestInit = {},
): Promise<Response> {
  return isProtectedBuilderResource(url)
    ? authenticatedBuilderFetch(url, options)
    : fetch(url, options);
}

async function fetchAuthenticatedImage(src: string, attempt = 1): Promise<string> {
  if (attempt === 1) {
    await new Promise((resolve) => window.setTimeout(resolve, Math.random() * 800));
  }

  const response = await authenticatedBuilderFetch(src, {
    method: "GET",
    headers: { Accept: "image/*" },
    // The session cache below is keyed by the content-versioned URL. Bypass
    // intermediary/browser HTTP caches so a newly generated version always
    // resolves to its current GCS object before entering that cache.
    cache: "no-store",
  });
  if (response.status === 429 && attempt < 3) {
    await new Promise((resolve) => window.setTimeout(resolve, attempt * 1000));
    return fetchAuthenticatedImage(src, attempt + 1);
  }
  if (!response.ok) {
    throw new Error(`Image request failed (${response.status}).`);
  }

  const blob = await response.blob();
  if (!blob.type.startsWith("image/")) {
    throw new Error("Image endpoint returned a non-image response.");
  }
  return URL.createObjectURL(blob);
}

/**
 * Resolve protected Builder images to a session-cached blob URL. A normal
 * <img src="/api/..."> request cannot attach the Auth0 bearer token.
 */
export function resolveAuthenticatedImageUrl(src: string): Promise<string> {
  if (!isProtectedBuilderResource(src)) return Promise.resolve(src);

  const cached = authenticatedImageCache.get(src);
  if (cached) return cached;

  const pending = fetchAuthenticatedImage(src)
    .catch((error) => {
      authenticatedImageCache.delete(src);
      throw error;
    });

  authenticatedImageCache.set(src, pending);
  return pending;
}
