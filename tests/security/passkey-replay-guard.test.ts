import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

function source(relativePath: string): string {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

test("passkey options routes create one-time challenge nonces", () => {
  const registerOptions = source("app/api/auth/passkey/register/options/route.ts");
  const loginOptions = source("app/api/auth/passkey/login/options/route.ts");
  const meRegisterOptions = source("app/api/me/passkeys/register/options/route.ts");

  assert.match(registerOptions, /createPasskeyChallengeNonce\(/);
  assert.match(loginOptions, /createPasskeyChallengeNonce\(/);
  assert.match(meRegisterOptions, /createPasskeyChallengeNonce\(/);

  assert.match(registerOptions, /challengeNonce/);
  assert.match(loginOptions, /challengeNonce/);
  assert.match(meRegisterOptions, /challengeNonce/);
});

test("passkey verify routes consume nonce atomically and reject replay", () => {
  const registerVerify = source("app/api/auth/passkey/register/verify/route.ts");
  const loginVerify = source("app/api/auth/passkey/login/verify/route.ts");
  const meRegisterVerify = source("app/api/me/passkeys/register/verify/route.ts");

  assert.match(registerVerify, /consumePasskeyChallengeNonce\(/);
  assert.match(loginVerify, /consumePasskeyChallengeNonce\(/);
  assert.match(meRegisterVerify, /consumePasskeyChallengeNonce\(/);

  assert.match(registerVerify, /passkey_session_replayed_or_expired/);
  assert.match(loginVerify, /passkey_session_replayed_or_expired/);
  assert.match(meRegisterVerify, /passkey_session_replayed_or_expired/);
});

