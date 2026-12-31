import assert from "node:assert/strict";
import test from "node:test";

import {
  findBillingTier,
  BILLING_TIERS, legacyBillingTier, tierForBlockPrice,
  invoiceCreditAmounts,
  isImmediateUpgrade,
  monthlyPromotionGrantKey,
  upgradeCreditDelta,
} from "../server/billing/catalog.ts";
import {
  BYOK_CREDITS_PER_MINUTE,
  calculateByokMaxRuntimeMs,
  calculateByokRuntimeCredits,
} from "../server/billing/runtimePricing.ts";

test("Solo 100 to Team 200 grants only the 100-credit difference", () => {
  assert.equal(upgradeCreditDelta(100, 200), 100);
  assert.equal(40 + upgradeCreditDelta(100, 200), 140);
});

test("Solo 100 to Team 100 is an immediate plan upgrade without additional credits", () => {
  const solo = findBillingTier("solo", 100);
  const team = findBillingTier("team", 100);
  assert.ok(solo);
  assert.ok(team);
  assert.equal(upgradeCreditDelta(solo.credits, team.credits), 0);
  assert.equal(isImmediateUpgrade(solo, team), true);
});

test("Solo 200 to Team 300 grants only 100 credits", () => {
  assert.equal(upgradeCreditDelta(200, 300), 100);
});

test("all 60 new tiers charge the unit rate and grant exactly the selected allowance", () => {
  const env = { STRIPE_PRICE_SOLO_BLOCK: "price_s", STRIPE_PRICE_TEAM_BLOCK: "price_t" };
  for (const [plan, usd, id] of [["solo",5,"price_s"], ["team",10,"price_t"]]) {
    for (let q = 1; q <= 30; q++) {
      const tier = tierForBlockPrice(id, q, env);
      assert.equal(tier.monthlyPriceUsd, usd * q);
      assert.equal(tier.credits, 100 * q);
      assert.equal(tier.planId, plan);
      for (const event of ["subscription_create", "subscription_cycle"]) {
        assert.deepEqual(invoiceCreditAmounts(plan, tier.credits, 0, undefined, event), { purchased: tier.credits, promotional: 0 });
      }
    }
    assert.equal(tierForBlockPrice(id, 0, env), null);
    assert.equal(tierForBlockPrice(id, 31, env), null);
  }
  assert.equal(BILLING_TIERS.length, 61);
  assert.equal(legacyBillingTier("team", 200).monthlyPriceUsd, 10);
  assert.equal(findBillingTier("team", 200).monthlyPriceUsd, 20);
  assert.deepEqual(invoiceCreditAmounts("team",200,200,"current","subscription_cycle",true), {purchased:200,promotional:200});
  assert.deepEqual(invoiceCreditAmounts("team",100,100,"current","subscription_cycle",true), {purchased:100,promotional:0});
});

test("multiple payments by one workspace share one monthly promotional grant", () => {
  const workspaceId = "workspace-1";
  assert.equal(monthlyPromotionGrantKey(workspaceId, new Date("2026-10-01T00:00:00Z")),
    monthlyPromotionGrantKey(workspaceId, new Date("2026-10-31T23:59:59Z")));
  assert.notEqual(monthlyPromotionGrantKey(workspaceId, new Date("2026-10-31T23:59:59Z")),
    monthlyPromotionGrantKey(workspaceId, new Date("2026-11-01T00:00:00Z")));
  assert.notEqual(monthlyPromotionGrantKey(workspaceId, new Date("2026-10-13T00:00:00Z")),
    monthlyPromotionGrantKey("workspace-2", new Date("2026-10-13T00:00:00Z")));
});

test("mixed changes with a lower price, credits, or plan rank wait for period end", () => {
  const solo3000 = findBillingTier("solo", 3000);
  const team100 = findBillingTier("team", 100);
  const team800 = findBillingTier("team", 800);
  const solo1200 = findBillingTier("solo", 1200);
  assert.ok(solo3000 && team100 && team800 && solo1200);
  assert.equal(isImmediateUpgrade(solo3000, team100), false);
  assert.equal(isImmediateUpgrade(team800, solo1200), false);
});

test("credit allowance decreases never create a negative grant", () => {
  assert.equal(upgradeCreditDelta(400, 100), 0);
});

test("BYOK runtime uses 100 credits per 10 active hours", () => {
  assert.equal(BYOK_CREDITS_PER_MINUTE, 1 / 6);
  assert.equal(calculateByokRuntimeCredits(60_000), 0.16667);
  assert.equal(calculateByokRuntimeCredits(10 * 60_000), 1.66667);
  assert.equal(calculateByokRuntimeCredits(60 * 60_000), 10);
  assert.equal(calculateByokRuntimeCredits(10 * 60 * 60_000), 100);
  assert.equal(calculateByokRuntimeCredits(90_000), 0.25);
  for (const tier of BILLING_TIERS.filter(tier => tier.planId !== "free")) {
    assert.equal(calculateByokMaxRuntimeMs(tier.credits), tier.credits / 10 * 3_600_000);
  }
});

test("BYOK runtime does not round short sessions up to a billing block", () => {
  assert.equal(calculateByokRuntimeCredits(1_000), 0.00278);
  assert.equal(calculateByokRuntimeCredits(0), 0);
  assert.equal(calculateByokRuntimeCredits(-1), 0);
});

test("available credits produce the matching BYOK runtime limit", () => {
  assert.equal(calculateByokMaxRuntimeMs(100), 10 * 60 * 60_000);
  assert.equal(calculateByokMaxRuntimeMs(10), 60 * 60_000);
  assert.equal(calculateByokMaxRuntimeMs(0.25), 90_000);
  assert.equal(calculateByokMaxRuntimeMs(0), 0);
});
