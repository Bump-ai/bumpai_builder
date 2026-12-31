// Offline only: no network, credentials, env vars or passphrase command-line arguments.
import { createDecipheriv, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";
import { open, rm } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
const scrypt = promisify(scryptCallback);
export async function decryptDatabasePortability(input, output, passphrase) {
  if (
    typeof passphrase !== "string" ||
    passphrase.length < 16 ||
    passphrase.length > 256
  )
    throw new Error("Invalid passphrase length.");
  const handle = await open(input, "r");
  let prefix, header, tag, size;
  try {
    size = (await handle.stat()).size;
    if (size > 513 * 1024 * 1024)
      throw new Error("Archive exceeds its size limit.");
    const start = Buffer.alloc(8192),
      { bytesRead } = await handle.read(start, 0, start.length, 0),
      bytes = start.subarray(0, bytesRead);
    if (bytes.subarray(0, 8).toString() !== "BUMPDB1\n")
      throw new Error("Unsupported archive.");
    const end = bytes.indexOf(10, 8);
    if (end < 0) throw new Error("Invalid archive header.");
    prefix = bytes.subarray(0, end + 1);
    header = JSON.parse(bytes.subarray(8, end).toString());
    if (
      header.version !== 1 ||
      header.cipher !== "aes-256-gcm" ||
      header.kdf !== "scrypt" ||
      header.N !== 16384 ||
      header.r !== 8 ||
      header.p !== 1 ||
      !/^[-A-Za-z0-9+/]{22}==$/.test(header.salt) ||
      !/^[-A-Za-z0-9+/]{16}$/.test(header.iv) ||
      size <= prefix.length + 16
    )
      throw new Error("Unsupported encryption parameters.");
    tag = Buffer.alloc(16);
    await handle.read(tag, 0, 16, size - 16);
  } finally {
    await handle.close();
  }
  const key = await scrypt(passphrase, Buffer.from(header.salt, "base64"), 32, {
      N: 16384,
      r: 8,
      p: 1,
      maxmem: 64 * 1024 * 1024,
    }),
    decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(header.iv, "base64"),
    );
  decipher.setAAD(prefix);
  decipher.setAuthTag(tag);
  let created = false;
  try {
    const destination = await open(output, "wx", 0o600);
    created = true;
    try {
      await pipeline(
        createReadStream(input, { start: prefix.length, end: size - 17 }),
        decipher,
        createWriteStream(output, { fd: destination.fd, autoClose: false }),
      );
    } finally {
      await destination.close();
    }
    return header;
  } catch {
    if (created) await rm(output, { force: true });
    throw new Error(
      "Decryption failed. Check the passphrase and archive integrity.",
    );
  } finally {
    key.fill(0);
  }
}
async function readPassphrase() {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("Use an interactive terminal to enter the passphrase.");
  process.stdout.write("Export passphrase (hidden): ");
  process.stdin.setRawMode(true);
  process.stdin.resume();
  try {
    return await new Promise((resolve, reject) => {
      let value = "";
      const listener = (chunk) => {
        for (const character of chunk.toString("utf8")) {
          if (character === "\u0003") {
            cleanup();
            reject(new Error("Cancelled."));
            return;
          }
          if (character === "\r" || character === "\n") {
            cleanup();
            resolve(value);
            return;
          }
          if (character === "\u007f" || character === "\b")
            value = value.slice(0, -1);
          else if (character >= " " && value.length < 256) value += character;
        }
      };
      function cleanup() {
        process.stdin.off("data", listener);
      }
      process.stdin.on("data", listener);
    });
  } finally {
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stdout.write("\n");
  }
}
async function main() {
  try {
    const [input, output, ...extra] = process.argv.slice(2);
    if (!input || !output || extra.length)
      throw new Error(
        "Usage: node scripts/decrypt-database-portability.mjs archive.bumpdb output.jsonl.gz",
      );
    const header = await decryptDatabasePortability(
      input,
      output,
      await readPassphrase(),
    );
    process.stdout.write(
      `Decrypted to the new private file ${output}. Contents: ${header.includes}.\n`,
    );
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  void main();
