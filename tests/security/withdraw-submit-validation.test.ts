import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeSignedWithdrawTxSummary,
  extractPaymentKeyHash,
} from "../../src/lib/withdrawTx";

test("invalid tx hex cannot be decoded", async () => {
  const summary = await decodeSignedWithdrawTxSummary("00zz", "policyasset");
  assert.equal(summary, null);
});

test("invalid wallet address has no payment key hash", async () => {
  const paymentKeyHash = await extractPaymentKeyHash("invalid-address");
  assert.equal(paymentKeyHash, null);
});
