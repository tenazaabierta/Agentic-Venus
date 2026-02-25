import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("dashboard price snapshot uses MAYZ live fast path plus retry before cache fallback", () => {
  const file = path.join(process.cwd(), "src/lib/lybiPriceSnapshot.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /MAYZ_FAST_TIMEOUT_MS\s*=\s*2400/);
  assert.match(source, /MAYZ_RETRY_TIMEOUT_MS\s*=\s*2600/);
  assert.match(source, /getLatestCache<\{\s*navAda\?: number\s*\}>\(MAYZ_SNAPSHOT_CACHE_KEY\)/);
  assert.match(source, /getLybiAdaPrimarySnapshot\(\{\s*maxAttempts:\s*1,/);
  assert.match(source, /lybiAdaSnapshotFast/);
  assert.match(source, /setDailyCache\(MAYZ_SNAPSHOT_CACHE_KEY/);
});

test("settings screen falls back to /api/lybi-price when dashboard price is missing", () => {
  const file = path.join(process.cwd(), "app/components/UserDashboard.tsx");
  const source = readFileSync(file, "utf8");

  assert.match(source, /PRICE_NULL_FALLBACK_COOLDOWN_MS\s*=\s*2\s*\*\s*60\s*\*\s*1000/);
  assert.match(source, /if\s*\(!priceJson && now >= priceNullFallbackNextAllowedAtRef\.current\)/);
  assert.match(source, /fetchPrivateJson<PriceResponse>\("\/api\/lybi-price"\)/);
});
