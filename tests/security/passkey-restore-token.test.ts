import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodePasskeyRestoreSession,
  encodePasskeyRestoreSession,
  type PasskeyRestoreSession,
} from "../../src/lib/passkeyRestoreToken";

const ORIGINAL_PASSKEY_CHALLENGE_SECRET = process.env.PASSKEY_CHALLENGE_SECRET;
const ORIGINAL_JWT_SECRET = process.env.JWT_SECRET;

function withTestSecrets(fn: () => void): void {
  process.env.PASSKEY_CHALLENGE_SECRET = ["test", "passkey", "restore", "value", "123456"].join("-");
  process.env.JWT_SECRET = ["test", "jwt", "restore", "value", "123456"].join("-");
  try {
    fn();
  } finally {
    process.env.PASSKEY_CHALLENGE_SECRET = ORIGINAL_PASSKEY_CHALLENGE_SECRET;
    process.env.JWT_SECRET = ORIGINAL_JWT_SECRET;
  }
}

function buildSession(createdAt: string): PasskeyRestoreSession {
  return {
    userId: 42,
    credentialId: "credential-base64url-id",
    createdAt,
  };
}

test("passkey restore token round-trip works for a fresh session", () => {
  withTestSecrets(() => {
    const token = encodePasskeyRestoreSession(buildSession(new Date().toISOString()));
    const decoded = decodePasskeyRestoreSession(token);
    assert.ok(decoded);
    assert.equal(decoded?.userId, 42);
    assert.equal(decoded?.credentialId, "credential-base64url-id");
  });
});

test("passkey restore token rejects tampered signatures", () => {
  withTestSecrets(() => {
    const token = encodePasskeyRestoreSession(buildSession(new Date().toISOString()));
    const [payload, sig] = token.split(".");
    const tamperedPayload = `${payload.slice(0, -1)}${payload.endsWith("a") ? "b" : "a"}`;
    const decoded = decodePasskeyRestoreSession(`${tamperedPayload}.${sig}`);
    assert.equal(decoded, null);
  });
});

test("passkey restore token rejects expired sessions", () => {
  withTestSecrets(() => {
    const expiredDate = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const token = encodePasskeyRestoreSession(buildSession(expiredDate));
    const decoded = decodePasskeyRestoreSession(token);
    assert.equal(decoded, null);
  });
});
