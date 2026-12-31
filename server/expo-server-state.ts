// This module holds the live URL of the running Expo dev server.

let expoServerUrl: string | null = null;

/**
 * Stores the discovered Expo server URL.
 * @param url The URL of the running Expo dev server (e.g., 'http://localhost:8081').
 */
export function setExpoServerUrl(url: string): void {
  console.log(`[State] Expo Server URL has been set to: ${url}`);
  expoServerUrl = url;
}

/**
 * Retrieves the stored Expo server URL.
 * @returns The URL string if it has been set, otherwise null.
 */
export function getExpoServerUrl(): string | null {
  return expoServerUrl;
}