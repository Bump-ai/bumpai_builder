import assert from "node:assert/strict";
import test from "node:test";
import { getDocArticle } from "../src/lib/api/docs.js";
import { ApiError } from "../src/lib/api/client.js";

test("public docs preserve published articles and handle unavailable legacy pages", async (t) => {
  const originalTarget = process.env.BUMP_API_PROXY_TARGET;
  process.env.BUMP_API_PROXY_TARGET = "https://docs-api.test";
  t.after(() => {
    if (originalTarget === undefined) delete process.env.BUMP_API_PROXY_TARGET;
    else process.env.BUMP_API_PROXY_TARGET = originalTarget;
  });

  let status = 200;
  const article = { id: "guide-1", slug: "legacy-guide", title: "Legacy guide", content: "<p>Guide content</p>" };
  const requested: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    requested.push(String(input));
    return new Response(JSON.stringify(status === 200 ? article : { error: "Unavailable" }), {
      status,
      headers: { "content-type": "application/json" },
    });
  });

  assert.deepEqual(await getDocArticle("legacy-guide"), article);
  for (status of [401, 403, 404]) {
    assert.equal(await getDocArticle("unavailable/guide"), null, `HTTP ${status} has no public article`);
  }
  assert.equal(requested[1], "https://docs-api.test/api/docs/articles/unavailable%2Fguide");
  status = 500;
  await assert.rejects(getDocArticle("legacy-guide"), (error) => error instanceof ApiError && error.status === 500);
});
