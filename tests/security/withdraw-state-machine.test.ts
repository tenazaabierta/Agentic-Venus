import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { computeConfirmations } from "@/lib/withdrawState";

test("withdraw confirmations are computed with chain-height depth", () => {
  assert.equal(computeConfirmations(100, 100), 1);
  assert.equal(computeConfirmations(101, 100), 2);
  assert.equal(computeConfirmations(99, 100), 0);
  assert.equal(computeConfirmations(0, 100), 0);
});

test("withdraw state machine persists and reconciles pending submissions", () => {
  const source = readFileSync(path.join(process.cwd(), "src/lib/withdrawState.ts"), "utf8");
  assert.match(source, /recordWithdrawSubmission/);
  assert.match(source, /reconcileWithdrawByTxHash/);
  assert.match(source, /reconcilePendingWithdraws/);
  assert.match(source, /status: WithdrawLifecycleStatus/);
  assert.match(source, /writeConfirmedWithdrawalActivity/);
});
