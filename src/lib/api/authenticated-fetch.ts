import { runHistoryCache } from "../builder/run-history-cache";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "";

let cachedToken: string | null = null;
let cachedTokenExpiry = 0;
let inFlightTokenRequest: Promise<string> | null = null;
let reauthenticationInProgress = false;

export class ReauthenticationRequiredError extends Error {
  constructor() {
    super("Your session needs to be refreshed.");
    this.name = "ReauthenticationRequiredError";
  }
}

export function isReauthenticationRequiredError(
  error: unknown,
): error is ReauthenticationRequiredError {
  return error instanceof ReauthenticationRequiredError;
}

function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return `${API_BASE}${path}`;
}

function tokenExpiry(token: string): number {
  try {
    const payload = token.split(".")[1];
    if (!payload) return Date.now() + 30 * 60_000;
    const normalized = payload.replaceAll("-", "+").replaceAll("_", "/");
    const decoded = JSON.parse(atob(normalized)) as { exp?: unknown };
    return typeof decoded.exp === "number" ? decoded.exp * 1000 : Date.now() + 30 * 60_000;
  } catch {
    return Date.now() + 30 * 60_000;
  }
}

export function clearBuilderAccessToken() {
  runHistoryCache.clear();
  cachedToken = null;
  cachedTokenExpiry = 0;
  reauthenticationInProgress = false;
}

export function getCachedBuilderAccessToken(): string | null {
  return cachedToken;
}

export async function getBuilderAccessToken(forceRefresh = false): Promise<string> {
  if (reauthenticationInProgress) throw new ReauthenticationRequiredError();
  if (!forceRefresh && cachedToken && Date.now() < cachedTokenExpiry - 60_000) return cachedToken;
  if (inFlightTokenRequest) return inFlightTokenRequest;

  const request = (async () => {
    const response = await fetch(apiUrl(`/api/auth/token?t=${Date.now()}`), {
      credentials: "include",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      if (response.status === 401 && typeof window !== "undefined") {
        const returnTo = `${window.location.pathname}${window.location.search}`;
        reauthenticationInProgress = true;
        window.location.replace(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
        throw new ReauthenticationRequiredError();
      }
      throw new Error(`Unable to obtain Builder access token (${response.status}).`);
    }
    const data = (await response.json()) as { token?: unknown };
    if (typeof data.token !== "string" || !data.token) throw new Error("Builder token response was invalid.");
    cachedToken = data.token;
    cachedTokenExpiry = tokenExpiry(data.token);
    return data.token;
  })();

  inFlightTokenRequest = request;
  try {
    return await request;
  } finally {
    if (inFlightTokenRequest === request) inFlightTokenRequest = null;
  }
}

export async function authenticatedBuilderFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const token = await getBuilderAccessToken();
  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (!headers.has("Accept")) headers.set("Accept", "application/json");

  let response = await fetch(apiUrl(path), {
    ...options,
    headers,
    credentials: "include",
  });
  if (response.status === 401) {
    clearBuilderAccessToken();
    const refreshed = await getBuilderAccessToken(true);
    headers.set("Authorization", `Bearer ${refreshed}`);
    response = await fetch(apiUrl(path), {
      ...options,
      headers,
      credentials: "include",
    });
  }
  return response;
}

export async function builderJson<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await authenticatedBuilderFetch(path, options);
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { error?: unknown; message?: unknown } | null;
    const message =
      (typeof data?.error === "string" && data.error) ||
      (typeof data?.message === "string" && data.message) ||
      `Builder request failed (${response.status}).`;
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export function builderApiUrl(path: string): string {
  return apiUrl(path);
}
