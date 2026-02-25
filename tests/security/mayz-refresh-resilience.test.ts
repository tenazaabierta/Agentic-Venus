import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("MAYZ fetch includes resilient request profiles", () => {
  const file = path.join(process.cwd(), "src/lib/mayz.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /MAYZ_REQUEST_HEADER_PROFILES/);
  assert.match(source, /User-Agent/);
  assert.match(source, /for \(const headers of MAYZ_REQUEST_HEADER_PROFILES\)/);
});

test("hourly refresh uses short retries before cache fallback", () => {
  const file = path.join(process.cwd(), "src/lib/lybiHourlyRefresh.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /fetchMayzNavSnapshot\(\{/);
  assert.match(source, /maxAttempts:\s*4/);
  assert.match(source, /baseTimeoutMs:\s*3500/);
  assert.match(source, /timeoutStepMs:\s*1000/);
  assert.match(source, /retryBackoffMs:\s*250/);
});
