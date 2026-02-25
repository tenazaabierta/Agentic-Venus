import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("vercel cron schedules background activity sync watcher", () => {
  const file = path.join(process.cwd(), "vercel.json");
  const source = readFileSync(file, "utf8");

  assert.match(source, /"path":\s*"\/api\/cron\/activity-sync"/);
  assert.match(source, /"schedule":\s*"\*\/15 \* \* \* \*"/);
});

test("activity sync cron route requires CRON_SECRET bearer auth and runs batch sync", () => {
  const file = path.join(process.cwd(), "app/api/cron/activity-sync/route.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /authorization/);
  assert.match(source, /Bearer \$\{secret\}/);
  assert.match(source, /runActivitySyncCronBatch/);
  assert.match(source, /batch/);
});

test("activity sync cron helper uses cursor + batch processing with forced balance refresh", () => {
  const file = path.join(process.cwd(), "src/lib/activitySyncCron.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /CURSOR_META_KEY/);
  assert.match(source, /buildUserMePayload\(uid,\s*\{\s*forceBalanceRefresh,\s*waitForActivitySync:\s*true/s);
  assert.match(source, /DEFAULT_BATCH_SIZE\s*=\s*6/);
  assert.match(source, /CONCURRENCY\s*=\s*2/);
});

test("blockfrost daily LYBI wallet movements support forceRefresh bypass", () => {
  const file = path.join(process.cwd(), "src/lib/blockfrost.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /getDailyLybiWalletMovements\(\s*address: string,\s*opts\?: \{ forceRefresh\?: boolean \}/);
  assert.match(source, /const forceRefresh = Boolean\(opts\?\.forceRefresh\)/);
  assert.match(source, /if \(!forceRefresh\) \{/);
});

test("user activity sync can process same-day tx movements and await sync in watcher mode", () => {
  const file = path.join(process.cwd(), "src/lib/userDashboard.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /waitForActivitySync\?: boolean/);
  assert.match(source, /if \(opts\?\.waitForActivitySync\) \{\s*await activitySyncPromise;/s);
  assert.match(source, /forceMovementRefresh:\s*Boolean\(opts\?\.forceBalanceRefresh\)/);
  assert.match(source, /if \(prevDate !== today && movementDate <= prevDate\) continue;/);
  assert.match(source, /sendUserPushNotificationBestEffort/);
});
