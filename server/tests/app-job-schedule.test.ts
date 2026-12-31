import test from "node:test";
import assert from "node:assert/strict";
import { nextJobTime } from "../services/app-functions/schedule.js";
test("cron uses explicit time zones, bounded minute frequency and deterministic DST handling", () => {
  assert.equal(
    nextJobTime(
      "*/5 * * * *",
      "Asia/Karachi",
      new Date("2026-10-26T10:01:00Z"),
    ).toISOString(),
    "2026-10-26T10:05:00.000Z",
  );
  assert.equal(
    nextJobTime(
      "0 9 * * *",
      "Asia/Karachi",
      new Date("2026-10-26T00:00:00Z"),
    ).toISOString(),
    "2026-10-26T04:00:00.000Z",
  );
  const spring = nextJobTime(
    "30 2 * * *",
    "America/New_York",
    new Date("2026-03-08T00:00:00Z"),
  );
  assert.equal(spring.toISOString(), "2026-03-08T07:30:00.000Z");
  const autumn = nextJobTime(
    "30 1 * * *",
    "America/New_York",
    new Date("2026-11-01T05:31:00Z"),
  );
  assert.equal(autumn.toISOString(), "2026-11-02T06:30:00.000Z");
  for (const args of [
    ["* * * * * *", "UTC"],
    ["@secondly", "UTC"],
    ["* * * * *", "invalid/timezone"],
    ["61 * * * *", "UTC"],
    ["H * * * *", "UTC"],
  ])
    assert.throws(() => nextJobTime(...(args as [string, string])));
});
