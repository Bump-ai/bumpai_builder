import assert from "node:assert/strict";
import test from "node:test";
import { historyHours, readHours } from "../services/app-database/resource-history.js";

test("24 completed hours retain measured zeroes and gaps; disk requires both rates", () => {
  const end = Date.UTC(2026, 10, 20), start = end - 86_400_000, hour = 3_600_000;
  const points = [0, 1, 2, 24, 25].map((offset) => ({
    interval: { endTime: new Date(start + offset * hour).toISOString() },
    value: { doubleValue: offset === 1 ? 0 : 0.4 },
  }));
  const rates = readHours([{ points }], start, end);
  assert.equal(rates.size, 3);
  assert.equal(readHours([{ points }, { points }], start, end).size, 0);
  const hours = historyHours(end, [rates, new Map(), new Map([[start, 3], [start + hour, 0]]), new Map([[start, 4]]), new Map([[start, 0.12]])]);
  assert.equal(hours.length, 24);
  assert.deepEqual(hours[0], { at: start, cpu: 0, memory: null, storage: 12, disk: 7 });
  assert.equal(hours[1].disk, null);
  assert.equal(hours[2].cpu, null);
  assert.equal(hours[23].cpu, 40);
});
