import { createHash } from "node:crypto";
import { AppDatabaseError } from "../app-database/config.js";
const cache = new Map<string, { expires: number; suffixes: Set<string> }>();
let active = 0;
/** Explicit creator opt-in. Only a five-character SHA-1 prefix leaves this server. */
export async function rejectBreachedPassword(
  password: string,
  fetcher: typeof fetch = fetch,
) {
  const digest = createHash("sha1")
    .update(password, "utf8")
    .digest("hex")
    .toUpperCase();
  const prefix = digest.slice(0, 5),
    suffix = digest.slice(5);
  let entry = cache.get(prefix);
  if (!entry || entry.expires < Date.now()) {
    if (active >= 4)
      throw new AppDatabaseError(
        "Password safety checks are busy. Try again shortly.",
        "APP_AUTH_PASSWORD_CHECK_BUSY",
        503,
      );
    active++;
    try {
      const response = await fetcher(
        `https://api.pwnedpasswords.com/range/${prefix}`,
        {
          redirect: "error",
          signal: AbortSignal.timeout(3000),
          headers: {
            "Add-Padding": "true",
            "User-Agent": "BumpAI-PasswordSafety",
          },
        },
      );
      if (!response.ok || !response.body) throw new Error("Unavailable");
      const reader = response.body.getReader();
      let size = 0;
      const chunks: Uint8Array[] = [];
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 256_000) throw new Error("Too large");
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      const lines = Buffer.concat(chunks)
        .toString("ascii")
        .trim()
        .split(/\r?\n/);
      if (
        !lines.length ||
        lines.some((line) => !/^[A-F0-9]{35}:\d+$/.test(line))
      )
        throw new Error("Malformed response");
      entry = {
        expires: Date.now() + 3_600_000,
        suffixes: new Set(
          lines
            .filter((line) => Number(line.slice(36)) > 0)
            .map((line) => line.slice(0, 35)),
        ),
      };
      if (cache.size >= 128) cache.delete(cache.keys().next().value!);
      cache.set(prefix, entry);
    } catch {
      throw new AppDatabaseError(
        "Password safety could not be checked. Try again shortly.",
        "APP_AUTH_PASSWORD_CHECK_UNAVAILABLE",
        503,
      );
    } finally {
      active--;
    }
  }
  if (entry.suffixes.has(suffix))
    throw new AppDatabaseError(
      "This password appears in known breaches. Choose a different password.",
      "APP_AUTH_PASSWORD_BREACHED",
    );
}
