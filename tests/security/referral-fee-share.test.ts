import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LYBI_MANAGER_SHARE_IN_BPX1E2,
  LYBI_REFERRAL_SHARE,
  calcReferralBonusUsd,
} from "../../src/lib/lybiFee";

test("referral fee share matches pdShare_InBPx1e2_Managers (33.00%)", () => {
  assert.equal(LYBI_MANAGER_SHARE_IN_BPX1E2, 3300);
  assert.equal(LYBI_REFERRAL_SHARE, 0.33);
});

test("referral fee calculation applies 33% of LYBI annual fee", () => {
  const depositUsd = 100;
  const lybiFundFeeAnnual = 0.01;
  const referralFeeAnnual = calcReferralBonusUsd(depositUsd, lybiFundFeeAnnual);
  assert.equal(referralFeeAnnual, 0.33);
});
