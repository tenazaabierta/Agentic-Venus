import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("db schema includes user_notifications table and dedupe/read indexes", () => {
  const file = path.join(process.cwd(), "src/lib/db.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /CREATE TABLE IF NOT EXISTS user_notifications/);
  assert.match(source, /payload_json\s+JSONB/);
  assert.match(source, /dedupe_key\s+TEXT NOT NULL/);
  assert.match(source, /read_at\s+TIMESTAMPTZ/);
  assert.match(source, /idx_user_notifications_dedupe_unique/);
  assert.match(source, /to_regclass\('public\.user_notifications'\)/);
});

test("userDashboard syncs notifications from user_activity and returns unread counters", () => {
  const file = path.join(process.cwd(), "src/lib/userDashboard.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /async function syncUserNotificationsFromActivity/);
  assert.match(source, /INSERT INTO user_notifications/);
  assert.match(source, /'activity:' \|\| ua\.id::text/);
  assert.match(source, /notificationsUnread:/);
  assert.match(source, /notifications:\s*notificationRows\.rows\.map/);
});

test("api/me degraded fallback includes notifications fields", () => {
  const file = path.join(process.cwd(), "app/api/me/route.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /notificationsUnread:\s*0/);
  assert.match(source, /notifications:\s*\[\]/);
});

test("notifications read route enforces auth action and marks rows as read", () => {
  const file = path.join(process.cwd(), "app/api/me/notifications/read/route.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /requireAuthAction/);
  assert.match(source, /me-notifications-read:/);
  assert.match(source, /UPDATE user_notifications/);
  assert.match(source, /read_at = COALESCE\(read_at, now\(\)\)/);
  assert.match(source, /WHERE user_id = \$1/);
});

test("dashboard UI renders notifications block and mark-all action", () => {
  const file = path.join(process.cwd(), "app/components/UserDashboard.tsx");
  const source = readFileSync(file, "utf8");

  assert.match(source, /notificationsTitle/);
  assert.match(source, /onMarkAllNotificationsRead/);
  assert.match(source, /\/api\/me\/notifications\/read/);
  assert.match(source, /home-notifications__badge/);
});
