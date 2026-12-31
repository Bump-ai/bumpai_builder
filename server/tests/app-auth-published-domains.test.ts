import test from "node:test";
import assert from "node:assert/strict";
import { appCallback } from "../services/app-auth/policy.js";

test("native auth accepts only this app's saved published domain in each environment", async () => {
  const previousLocal = process.env.BUMP_LOCAL_MODE;
  const previousPreview = process.env.PREVIEW_DOMAIN;
  try {
    process.env.BUMP_LOCAL_MODE = "false";
    for (const [root, host] of [
      ["devsites.example.com", "focusflow.devsites.example.com"],
      ["sites.example.com", "focusflow.sites.example.com"],
    ]) {
      process.env.PREVIEW_DOMAIN = root;
      const project = {
        _id: "123456789012345678901234",
        publishedUrl: `https://${host}/`,
      };
      const ownCallback = `https://${host}/?bump_auth=bump`;
      assert.equal((await appCallback(ownCallback, project)).origin, `https://${host}`);
      await assert.rejects(
        appCallback(`https://other.${root}/?bump_auth=bump`, project),
        /Invalid app callback/,
      );
      await assert.rejects(
        appCallback(`https://${host}/other?bump_auth=bump`, project),
        /Invalid app callback/,
      );
    }
  } finally {
    if (previousLocal === undefined) delete process.env.BUMP_LOCAL_MODE;
    else process.env.BUMP_LOCAL_MODE = previousLocal;
    if (previousPreview === undefined) delete process.env.PREVIEW_DOMAIN;
    else process.env.PREVIEW_DOMAIN = previousPreview;
  }
});
