/**
 * Data-access client for the documented Bump AI backend
 * (docs/architecture/api-overview.md). It targets the real REST endpoints, but
 * is a no-op until a backend is configured — so the app runs locally with no
 * fabricated data and every surface shows its documented empty state.
 *
 * Enable by setting NEXT_PUBLIC_API_ENABLED="true" (and BUMP_API_PROXY_TARGET
 * or NEXT_PUBLIC_API_BASE_URL). See .env.example.
 */

/** Whether a backend is wired up. When false, resource calls resolve to empty. */
export function isApiEnabled(): boolean {
  return process.env.NEXT_PUBLIC_API_ENABLED !== "false";
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Thrown internally when the backend is not configured. */
export class NotConnectedError extends Error {
  constructor() {
    super("Backend is not connected");
    this.name = "NotConnectedError";
  }
}

type RequestOptions = Omit<RequestInit, "body"> & { body?: unknown };

function publicApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const publicBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? "";
  if (typeof window !== "undefined") return `${publicBase}${path}`;
  const serverBase =
    process.env.BUMP_API_PROXY_TARGET ||
    publicBase ||
    process.env.AUTH0_BASE_URL ||
    "";
  if (!serverBase) throw new NotConnectedError();
  return `${serverBase.replace(/\/+$/, "")}${path}`;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  if (!isApiEnabled()) {
    throw new NotConnectedError();
  }

  const { body, headers, ...rest } = options;
  const res = await authenticatedBuilderFetch(path, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...headers,
    },
    body: body != null ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as
      | { error?: unknown; message?: unknown; fields?: unknown }
      | null;
    const message =
      (typeof payload?.message === "string" && payload.message) ||
      (typeof payload?.error === "string" && payload.error) ||
      `Request failed: ${path}`;
    const fields =
      payload?.fields && typeof payload.fields === "object"
        ? Object.fromEntries(
            Object.entries(payload.fields).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : undefined;
    throw new ApiError(message, res.status, fields);
  }

  // Guard against an HTML error page slipping through the proxy.
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export const apiClient = {
  get: <T>(path: string, options?: Omit<RequestOptions, 'body' | 'method'>) =>
    request<T>(path, { ...options, method: "GET", cache: "no-store" }),
  post: <T>(path: string, body?: unknown, options: Omit<RequestOptions, 'body' | 'method'> = {}) => request<T>(path, { ...options, method: "POST", body }),
  put: <T>(path: string, body?: unknown) => request<T>(path, { method: "PUT", body }),
  patch: <T>(path: string, body?: unknown, options: Omit<RequestOptions, 'body' | 'method'> = {}) => request<T>(path, { ...options, method: "PATCH", body }),
  delete: <T>(path: string, options: Omit<RequestOptions, 'body' | 'method'> = {}) => request<T>(path, { ...options, method: "DELETE" }),
};

async function publicRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, headers, ...rest } = options;
  let res: Response;
  try {
    res = await fetch(publicApiUrl(path), {
      ...rest,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...headers,
      },
      body: body != null ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new NotConnectedError();
  }
  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as
      | { error?: unknown; message?: unknown }
      | null;
    const message =
      (typeof payload?.message === "string" && payload.message) ||
      (typeof payload?.error === "string" && payload.error) ||
      `Request failed: ${path}`;
    throw new ApiError(message, res.status);
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return undefined as T;
  return await res.json() as T;
}

/** Requests for endpoints that intentionally allow anonymous visitors. */
export const publicApiClient = {
  get: <T>(path: string, options?: Omit<RequestOptions, "body" | "method">) => publicRequest<T>(path, { ...options, method: "GET" }),
  post: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, "body" | "method">) => publicRequest<T>(path, { ...options, method: "POST", body }),
  patch: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, "body" | "method">) => publicRequest<T>(path, { ...options, method: "PATCH", body }),
};

/** Production controllers commonly wrap resources as `{ success, data }`. */
export function unwrapData<T>(value: unknown): T | null {
  if (value == null) return null;
  if (typeof value === "object" && "data" in value) {
    return (value as { data?: T | null }).data ?? null;
  }
  return value as T;
}

/**
 * Resolve a request, falling back to a default when the backend is not
 * connected (NotConnectedError) so callers get honest empty state instead of
 * a thrown error. Real API/network errors still propagate.
 */
export async function withFallback<T>(op: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await op();
  } catch (err) {
    if (err instanceof NotConnectedError || (err instanceof ApiError && err.status === 404)) return fallback;
    throw err;
  }
}
import { authenticatedBuilderFetch } from "./authenticated-fetch";
