import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodePasskeyChallenge,
  encodePasskeyChallenge,
  type PasskeyChallengeSession,
} from "../../src/lib/passkeyChallengeToken";

const ORIGINAL_PASSKEY_CHALLENGE_SECRET = process.env.PASSKEY_CHALLENGE_SECRET;
const ORIGINAL_JWT_SECRET = process.env.JWT_SECRET;

function withTestSecrets(fn: () => void): void {
  process.env.PASSKEY_CHALLENGE_SECRET = ["test", "passkey", "challenge", "value", "123456"].join("-");
  process.env.JWT_SECRET = ["test", "jwt", "value", "123456"].join("-");
  try {
    fn();
  } finally {
    process.env.PASSKEY_CHALLENGE_SECRET = ORIGINAL_PASSKEY_CHALLENGE_SECRET;
    process.env.JWT_SECRET = ORIGINAL_JWT_SECRET;
  }
}

function buildSession(createdAt: string): PasskeyChallengeSession {
  return {
    flow: "register",
    challenge: "test-challenge",
    challengeNonce: "nonce-test-123",
    userId: 42,
    rpID: "cashbridge.example",
    origin: "https://cashbridge.example",
    createdAt,
    signup: {
      phone: "pk_test",
      name: "Test",
      username: "tester",
      referralCode: null,
      walletAddress: "addr1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlhf8z0lq8yfx8m6t0k0wxh9j4k4v9z8t4d0q9r6gr7yn3z5c4f9h4jsz0z8n3",
    },
  };
}

test("passkey challenge token round-trip works for a fresh session", () => {
  withTestSecrets(() => {
    const token = encodePasskeyChallenge(buildSession(new Date().toISOString()));
    const decoded = decodePasskeyChallenge(token);
    assert.ok(decoded);
    assert.equal(decoded?.challenge, "test-challenge");
    assert.equal(decoded?.userId, 42);
  });
});

test("passkey challenge token rejects tampered signatures", () => {
  withTestSecrets(() => {
    const token = encodePasskeyChallenge(buildSession(new Date().toISOString()));
    const [payload, sig] = token.split(".");
    const tamperedPayload = `${payload.slice(0, -1)}${payload.endsWith("a") ? "b" : "a"}`;
    const decoded = decodePasskeyChallenge(`${tamperedPayload}.${sig}`);
    assert.equal(decoded, null);
  });
});

test("passkey challenge token rejects expired sessions", () => {
  withTestSecrets(() => {
    const expiredDate = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    const token = encodePasskeyChallenge(buildSession(expiredDate));
    const decoded = decodePasskeyChallenge(token);
    assert.equal(decoded, null);
  });
});
