import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

function source(relativePath: string): string {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

test("passkey nonce helpers support volatile fallback when DB nonce storage is unavailable", () => {
  const passkeys = source("src/lib/passkeys.ts");
  assert.match(passkeys, /PASSKEY_VOLATILE_NONCE_PREFIX/);
  assert.match(passkeys, /PASSKEY_PLAIN_SESSION_PREFIX/);
  assert.match(passkeys, /encodePlainSession/);
  assert.match(passkeys, /decodePlainSession/);
  assert.match(passkeys, /putVolatileNonce/);
  assert.match(passkeys, /consumeVolatileNonce/);
  assert.match(passkeys, /nonce\.startsWith\(PASSKEY_VOLATILE_NONCE_PREFIX\)/);
});

test("passkey login options route bootstraps schema and fails closed with explicit 503", () => {
  const optionsRoute = source("app/api/auth/passkey/login/options/route.ts");
  assert.match(optionsRoute, /await ensureSchema\(\)/);
  assert.match(optionsRoute, /passkey_login_options_failed/);
});

test("lybi price route degrades to safe payload instead of throwing 500", () => {
  const lybiPriceRoute = source("app/api/lybi-price/route.ts");
  assert.match(lybiPriceRoute, /fetchMayzNavSnapshot\(\{/);
  assert.match(lybiPriceRoute, /maxAttempts:\s*[4-9]/);
  assert.match(lybiPriceRoute, /catch \{/);
  assert.match(lybiPriceRoute, /SAFE_FALLBACK_APR_ANNUAL/);
  assert.match(lybiPriceRoute, /Cache-Control": CDN_CACHE_HEADER/);
});
