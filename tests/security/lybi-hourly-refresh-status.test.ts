import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("hourly LYBI refresh persists status snapshot for admin alerts", () => {
  const file = path.join(process.cwd(), "src/lib/lybiHourlyRefresh.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /LYBI_REFRESH_STATUS_CACHE_KEY\s*=\s*"lybi:hourly-refresh:last"/);
  assert.match(source, /setDailyCache<LybiRefreshStatusPayload>\(LYBI_REFRESH_STATUS_CACHE_KEY/);
  assert.match(source, /fallbackUsed/);
  assert.match(source, /liveSourceUsed/);
});

test("admin page includes LYBI refresh alert and provenance row", () => {
  const file = path.join(process.cwd(), "app/admin/page.tsx");
  const source = readFileSync(file, "utf8");

  assert.match(source, /LYBI hourly refresh status/);
  assert.match(source, /LYBI hourly refresh failed/);
  assert.match(source, /LYBI refresh is using cache fallback/);
  assert.match(source, /if \(!lybiRefreshCache\)/);
  assert.match(source, /refreshLybiPriceNow\(\)/);
});
