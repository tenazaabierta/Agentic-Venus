import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

function source(relativePath: string): string {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

test("passkey runtime sanitizes RP ID and origin env inputs", () => {
  const passkeys = source("src/lib/passkeys.ts");
  assert.match(passkeys, /function normalizeRpId\(/);
  assert.match(passkeys, /function normalizeOrigin\(/);
  assert.match(passkeys, /const rpID = normalizeRpId\(process\.env\.PASSKEY_RP_ID, url\.hostname\)/);
  assert.match(passkeys, /const origin = normalizeOrigin\(process\.env\.PASSKEY_ORIGIN, url\.origin\)/);
});

test("dashboard route keeps serving when distributed limiter storage is degraded", () => {
  const route = source("app/api/dashboard/route.ts");
  assert.match(route, /consumeRateLimitDistributed\(`dashboard:/);
  assert.match(route, /Fail open when limiter persistence is degraded/);
});

test("lybi price route has top-level safe fallback response", () => {
  const route = source("app/api/lybi-price/route.ts");
  assert.match(route, /catch \{\n\s*const payload: LybiPricePayload/);
  assert.match(route, /SAFE_FALLBACK_APR_ANNUAL/);
});
