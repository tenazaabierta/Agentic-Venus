import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

function source(relativePath: string): string {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

test("passkey register options require invitation and validate inviter via wallet ownership", () => {
  const registerOptions = source("app/api/auth/passkey/register/options/route.ts");
  assert.match(registerOptions, /invitation_required/);
  assert.match(registerOptions, /invalid_referral_code/);
  assert.match(registerOptions, /self_referral_not_allowed/);
  assert.match(registerOptions, /FROM wallets w/);
  assert.match(registerOptions, /JOIN users u ON u\.id = w\.user_id/);
  assert.match(registerOptions, /WHERE w\.address = \$1/);
});

test("passkey register verify re-checks invitation against wallets before account creation", () => {
  const registerVerify = source("app/api/auth/passkey/register/verify/route.ts");
  assert.match(registerVerify, /invitation_required/);
  assert.match(registerVerify, /invalid_referral_code/);
  assert.match(registerVerify, /self_referral_not_allowed/);
  assert.match(registerVerify, /FROM wallets w/);
  assert.match(registerVerify, /JOIN users u ON u\.id = w\.user_id/);
  assert.match(registerVerify, /WHERE w\.address = \$1/);
});

test("self-service account deletion requires recent passkey re-auth and clears auth session", () => {
  const deleteRoute = source("app/api/me/account/delete/route.ts");
  assert.match(deleteRoute, /passkey_reauth_required/);
  assert.match(deleteRoute, /DELETE FROM users/);
  assert.match(deleteRoute, /clearAuthCookie\(\)/);
  assert.match(deleteRoute, /clearPasskeyRestoreSession\(\)/);
});
