import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

function source(relativePath: string): string {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

test("withdraw context creates one-time intent id", () => {
  const ctxRoute = source("app/api/me/withdraw/context/route.ts");
  assert.match(ctxRoute, /createWithdrawIntent\(/);
  assert.match(ctxRoute, /intentId/);
});

test("withdraw submit requires and consumes intent id before broadcast", () => {
  const submitRoute = source("app/api/me/withdraw/submit/route.ts");
  assert.match(submitRoute, /withdraw_intent_missing/);
  assert.match(submitRoute, /consumeWithdrawIntent\(/);
  assert.match(submitRoute, /readWithdrawIntent\(/);
  assert.match(submitRoute, /withdraw_intent_invalid_or_consumed/);
  assert.match(submitRoute, /markWithdrawIntentSubmitted\(/);
  assert.match(submitRoute, /recordWithdrawSubmission\(/);
  assert.match(submitRoute, /reconcileWithdrawByTxHash\(/);
});
