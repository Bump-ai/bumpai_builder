import test from "node:test";
import assert from "node:assert/strict";
import {
  accountPolicy,
  validateAccountPolicy,
  validatePassword,
} from "../services/app-auth/settings.js";
import { createHash } from "node:crypto";
import { rejectBreachedPassword } from "../services/app-auth/breached-passwords.js";
test("account policy bounds reject unsupported controls and unsafe values", () => {
  assert.equal(accountPolicy().passwordMinLength, 12);
  for (const input of [
    { passwordMinLength: 7 },
    { passwordMinLength: 129 },
    { emailLinkMinutes: 0 },
    { emailSendsPerHour: 21 },
    { requireNumber: "true" },
    { arbitrary: true },
  ])
    assert.throws(() => validateAccountPolicy(input));
  const strict = validateAccountPolicy({
    passwordMinLength: 8,
    requireUppercase: true,
    requireNumber: true,
    requireSymbol: true,
  });
  assert.throws(() => validatePassword("longenoughpassword", strict));
  assert.equal(validatePassword("Abcdef12!", strict), "Abcdef12!");
  assert.throws(() => validatePassword("short"));
});
test("breach checks send only padded hash prefixes, cache ranges and fail closed", async () => {
  const password = "a-test-password-for-range-verification";
  const hash = createHash("sha1").update(password).digest("hex").toUpperCase();
  let calls = 0;
  const fetcher: typeof fetch = async (url, options) => {
    calls++;
    assert.equal(
      url,
      `https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`,
    );
    assert.equal((options?.headers as any)["Add-Padding"], "true");
    assert.equal(options?.body, undefined);
    return new Response(`${hash.slice(5)}:2\r\n${"0".repeat(35)}:0`);
  };
  await assert.rejects(
    rejectBreachedPassword(password, fetcher),
    /known breaches/,
  );
  await assert.rejects(
    rejectBreachedPassword(password, fetcher),
    /known breaches/,
  );
  assert.equal(calls, 1);
  await assert.rejects(
    rejectBreachedPassword(
      "a-different-test-password",
      async () => new Response("broken", { status: 503 }),
    ),
    /could not be checked/,
  );
});
