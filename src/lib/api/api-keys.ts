import type { ApiKey, ApiKeyInput } from "@/types";
import { isApiEnabled } from "./client";
import { builderJson } from "./authenticated-fetch";
import { createServerSalt, encryptApiKey } from "@/lib/builder/api-key-crypto";

/**
 * BYOK provider keys (docs/pages/web-app/builder.md — /api/api-key/*, useApiKey).
 * Keys are backend-owned and encrypted server-side, so the stored-key list is
 * empty locally and mutations report honest unavailability. The "Platform Key"
 * default needs no key and always works.
 */

export function listApiKeys(): Promise<ApiKey[]> {
  if (!isApiEnabled()) return Promise.resolve([]);
  return builderJson<{ keys?: ApiKey[] }>("/api/api-key/keys")
    .then((response) => response.keys || [])
    .catch(() => []);
}

export async function addApiKey(input: ApiKeyInput): Promise<boolean> {
  if (!isApiEnabled()) return false;
  if (process.env.NEXT_PUBLIC_CREDENTIAL_BROKER_ENABLED === "true") {
    await builderJson("/api/api-key/keys", {
      method: "POST",
      body: JSON.stringify({ provider: input.provider, label: input.label, key: input.key }),
    });
    return true;
  }
  const serverSalt = createServerSalt();
  const encryptedKey = await encryptApiKey(input.key, serverSalt);
  await builderJson("/api/api-key/keys", {
    method: "POST",
    body: JSON.stringify({
      provider: input.provider,
      label: input.label,
      encryptedKey,
      serverSalt,
    }),
  });
  return true;
}

export async function removeApiKey(id: string): Promise<boolean> {
  if (!isApiEnabled()) return false;
  await builderJson(`/api/api-key/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
  return true;
}

export async function setDefaultApiKey(id: string): Promise<boolean> {
  if (!isApiEnabled()) return false;
  await builderJson(`/api/api-key/keys/${encodeURIComponent(id)}/default`, { method: "PATCH" });
  return true;
}
