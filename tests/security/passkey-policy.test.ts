import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PASSKEY_REQUIRE_USER_VERIFICATION,
  PASSKEY_USER_VERIFICATION,
} from "../../src/lib/passkeyPolicy";

test("passkey policy requires user verification", () => {
  assert.equal(PASSKEY_USER_VERIFICATION, "required");
  assert.equal(PASSKEY_REQUIRE_USER_VERIFICATION, true);
});
