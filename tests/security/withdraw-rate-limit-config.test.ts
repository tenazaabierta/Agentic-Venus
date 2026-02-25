import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

// ── REL-001: Financial endpoints must use conservative rate limits ───────────
// Withdraw submission is a financial operation.  Allowing 20 attempts/min
// enables brute-force recycling of expired intents.  The limit is capped at 5.

test("withdraw submit endpoint uses a rate limit of at most 5 per minute", () => {
  const src = readFileSync(
    path.join(process.cwd(), "app/api/me/withdraw/submit/route.ts"),
    "utf8",
  );
  // Extract the `max` value passed to consumeRateLimitDistributed for the
  // withdraw-submit key.  A conservative approach: just assert the literal
  // value 20 is NOT present as the max for this endpoint.
  assert.doesNotMatch(
    src,
    /withdraw-submit[\s\S]{0,200}max:\s*20/,
    "withdraw submit rate limit must not be 20/min — use 5 for financial operations",
  );
  assert.match(
    src,
    /withdraw-submit[\s\S]{0,200}max:\s*[1-5],/,
    "withdraw submit rate limit must be at most 5/min",
  );
});
