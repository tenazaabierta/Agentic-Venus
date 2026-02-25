import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("user activity sync keeps wallet tx probing even when same-day snapshot is unchanged", () => {
  const source = readFileSync(path.join(process.cwd(), "src/lib/userDashboard.ts"), "utf8");
  assert.match(source, /lybiUnchanged && totalUnchanged && navUnchanged && !args\.wallet\) return;/);
});

test("admin page shows activity sync cron status and LYBI holdings distribution", () => {
  const source = readFileSync(path.join(process.cwd(), "app/admin/page.tsx"), "utf8");
  assert.match(source, /getActivitySyncCronStatus/);
  assert.match(source, /Activity Sync Cron Status/);
  assert.match(source, /LYBI Holdings Distribution/);
  assert.match(source, /buildUserMePayload\(target\.id,\s*\{\s*forceBalanceRefresh:\s*true,\s*waitForActivitySync:\s*true/s);
});

test("passkeys self endpoint returns passkey item summaries in addition to count", () => {
  const source = readFileSync(path.join(process.cwd(), "app/api/me/passkeys/route.ts"), "utf8");
  assert.match(source, /listUserPasskeys/);
  assert.match(source, /return NextResponse\.json\(\{ count, items \}\)/);
});

test("actions settings can show registered passkey list and push button surfaces config feedback", () => {
  const source = readFileSync(path.join(process.cwd(), "app/components/UserDashboard.tsx"), "utf8");
  assert.match(source, /setShowPasskeyList/);
  assert.match(source, /t\.settings\.passkeyShowRegistered/);
  assert.match(source, /t\.settings\.passkeyHideRegistered/);
  assert.match(source, /if \(pushState && !pushState\.configured\)/);
  assert.match(source, /disabled=\{pushBusy \|\| !pushState\?\.supported\}/);
});

test("push helper can auto-generate runtime VAPID keys when env vars are missing", () => {
  const source = readFileSync(path.join(process.cwd(), "src/lib/push.ts"), "utf8");
  assert.match(source, /webpush\.generateVAPIDKeys\(\)/);
  assert.match(source, /runtimeGeneratedVapid/);
});

test("LYBI price endpoints and snapshots use coherent pair fallback from hourly DB cache", () => {
  const files = [
    "src/lib/lybiHourlyRefresh.ts",
    "src/lib/lybiPriceSnapshot.ts",
    "app/api/lybi-price/route.ts",
    "app/api/price/lybi/route.ts",
  ];
  const joined = files.map((f) => readFileSync(path.join(process.cwd(), f), "utf8")).join("\n");
  assert.match(joined, /getLatestCoherentLybiPricePair/);
});

test("admin lybi_price fetch action uses strict MAYZ live fetch instead of hourly cache fallback helper", () => {
  const source = readFileSync(path.join(process.cwd(), "app/api/admin/dashboard/fetch/route.ts"), "utf8");
  assert.match(source, /fetchMayzNavSnapshot\(\{/);
  assert.doesNotMatch(source, /const refreshed = await refreshLybiPriceNow\(\)/);
  assert.doesNotMatch(source, /\(cache fallback\)/);
});
