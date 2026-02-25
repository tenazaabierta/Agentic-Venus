import assert from "node:assert/strict";
import { test } from "node:test";
import { consumeRateLimit, consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";

test("rate limiter blocks when max is exceeded in window", () => {
  const key = `test-rate-limit-${Date.now()}`;
  const opts = { max: 2, windowMs: 30_000 };

  const first = consumeRateLimit(key, opts);
  const second = consumeRateLimit(key, opts);
  const third = consumeRateLimit(key, opts);

  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
  assert.equal(third.allowed, false);
  assert.ok(third.retryAfterSec >= 1);
  assert.equal(first.source, "memory");
});

test("distributed limiter fails over to memory when DB is unavailable", async () => {
  const key = `test-distributed-rate-limit-${Date.now()}`;
  const opts = { max: 1, windowMs: 30_000 };

  const first = await consumeRateLimitDistributed(key, opts);
  const second = await consumeRateLimitDistributed(key, opts);

  assert.equal(first.allowed, true);
  assert.equal(second.allowed, false);
  assert.ok(second.retryAfterSec >= 1);
  assert.ok(first.source === "memory" || first.source === "db");
});

test("distributed limiter logs warning and opens circuit after repeated DB failures", async () => {
  // Reset circuit state so this test is isolated from any prior DB failures.
  (globalThis as Record<string, unknown>).__cashbridge_rate_limit_circuit = {
    consecutiveFailures: 0,
    openUntil: 0,
  };

  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(String(args[0])); };

  // In the test environment the DB pool is unavailable — every distributed call falls back.
  // CIRCUIT_FAILURE_THRESHOLD is 3, so after 3 calls the circuit opens.
  const key = `circuit-test-${Date.now()}`;
  const opts = { max: 100, windowMs: 30_000 };

  await consumeRateLimitDistributed(key, opts); // failure 1
  await consumeRateLimitDistributed(key, opts); // failure 2
  await consumeRateLimitDistributed(key, opts); // failure 3 — circuit opens

  console.warn = origWarn;

  const circuit = (globalThis as Record<string, unknown>).__cashbridge_rate_limit_circuit as
    { consecutiveFailures: number; openUntil: number } | undefined;

  assert.ok(warnings.length >= 3, "expected at least one warn per DB failure");
  assert.ok(warnings.some(w => /circuit open/i.test(w)), "expected circuit-open warning on threshold");
  assert.ok(circuit && circuit.openUntil > Date.now(), "circuit should be open after threshold failures");

  // A 4th call should skip DB (circuit is open) and still return a result.
  const after = await consumeRateLimitDistributed(key, opts);
  assert.ok(after.source === "memory", "should use memory while circuit is open");
});

test("client ip prefers trusted proxy headers over spoofable x-forwarded-for", () => {
  const req = new Request("https://cashbridge.test/api", {
    headers: {
      "x-vercel-forwarded-for": "203.0.113.10",
      "x-forwarded-for": "198.51.100.1, 198.51.100.2",
    },
  });
  assert.equal(getClientIp(req), "203.0.113.10");
});

test("client ip parser uses right-most forwarded value and rejects malformed input", () => {
  const req = new Request("https://cashbridge.test/api", {
    headers: {
      "x-forwarded-for": "bad, 198.51.100.22",
    },
  });
  assert.equal(getClientIp(req), "198.51.100.22");

  const invalidReq = new Request("https://cashbridge.test/api", {
    headers: {
      "x-forwarded-for": "invalid-value",
      "x-real-ip": "also-invalid",
    },
  });
  assert.equal(getClientIp(invalidReq), "unknown");
});
