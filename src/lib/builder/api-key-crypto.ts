const BROWSER_KEY_STORAGE = "bumpai_api_key_browser_key";
const BROWSER_KEY_VERSION = "v1";

async function getOrCreateBrowserKey(): Promise<string> {
  const stored = window.localStorage.getItem(BROWSER_KEY_STORAGE);
  if (stored) {
    try {
      const value = JSON.parse(stored) as { version?: unknown; key?: unknown };
      if (value.version === BROWSER_KEY_VERSION && typeof value.key === "string") return value.key;
    } catch {
      // Replace malformed legacy values with a valid browser key.
    }
  }

  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = btoa(String.fromCharCode(...bytes));
  window.localStorage.setItem(BROWSER_KEY_STORAGE, JSON.stringify({ version: BROWSER_KEY_VERSION, key }));
  return key;
}

async function deriveKey(serverSalt: string, usages: KeyUsage[]): Promise<CryptoKey> {
  const browserKey = Uint8Array.from(atob(await getOrCreateBrowserKey()), (character) => character.charCodeAt(0));
  const salt = Uint8Array.from(atob(serverSalt), (character) => character.charCodeAt(0));
  const base = await crypto.subtle.importKey("raw", browserKey, { name: "HKDF" }, false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt,
      info: new TextEncoder().encode("bumpai-api-key-encryption"),
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

export function createServerSalt(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

export async function encryptApiKey(plaintext: string, serverSalt: string): Promise<string> {
  const key = await deriveKey(serverSalt, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  const combined = new Uint8Array(iv.length + encrypted.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(encrypted), iv.length);
  return btoa(String.fromCharCode(...combined));
}

export async function decryptApiKey(ciphertext: string, serverSalt: string): Promise<string> {
  const key = await deriveKey(serverSalt, ["decrypt"]);
  const combined = Uint8Array.from(atob(ciphertext), (character) => character.charCodeAt(0));
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: combined.slice(0, 12) },
    key,
    combined.slice(12),
  );
  return new TextDecoder().decode(decrypted);
}
