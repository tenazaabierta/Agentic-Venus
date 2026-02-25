import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const loginOptionsPath = path.resolve(process.cwd(), "app/api/auth/passkey/login/options/route.ts");

test("passkey login options avoids account enumeration by not exposing missing-user errors", () => {
  const source = readFileSync(loginOptionsPath, "utf8");
  assert.doesNotMatch(source, /user_not_found/);
  assert.doesNotMatch(source, /no_passkeys_for_user/);
});

