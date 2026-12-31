const test = require("node:test");
const assert = require("node:assert/strict");
const { installLocalAppAuthRouting } = require("./local-app-auth-routing");
test("only local diagnostic configuration requests are translated to the host", async () => {
  let predicate, handler;
  const page = {
    route: async (match, action) => {
      predicate = match;
      handler = action;
    },
  };
  assert.equal(
    await installLocalAppAuthRouting(page, {
      NODE_ENV: "production",
      BUMP_LOCAL_MODE: "true",
    }),
    false,
  );
  assert.equal(await installLocalAppAuthRouting(page, {}), false);
  assert.equal(
    await installLocalAppAuthRouting(page, { BUMP_LOCAL_MODE: "true" }),
    true,
  );
  const url =
    "http://app.bump.localhost:3100/api/app-auth/123456789012345678901234/account";
  assert.equal(predicate(new URL(url)), true);
  for (const invalid of [
    url.replace("app.bump.localhost", "evil.test"),
    url.replace("/account", "/users"),
    url.replace("3100", "3109"),
  ])
    assert.equal(predicate(new URL(invalid)), false);
  let forwarded,
    fulfilled,
    continued = 0;
  const request = (action) => ({
    url: () => url,
    method: () => "POST",
    postDataJSON: () => ({ action }),
  });
  const response = { status: 503 };
  await handler({
    request: () => request("config"),
    fetch: async (args) => {
      forwarded = args;
      return response;
    },
    fulfill: async (args) => {
      fulfilled = args;
    },
  });
  assert.equal(
    forwarded.url,
    "http://host.docker.internal:3101/api/app-auth/123456789012345678901234/account",
  );
  assert.deepEqual(forwarded.headers, { "Content-Type": "application/json" });
  assert.equal(fulfilled.response, response); // Preserve real failures, too.
  await handler({
    request: () => request("login"),
    continue: async () => {
      continued++;
    },
  });
  assert.equal(continued, 1);
});
