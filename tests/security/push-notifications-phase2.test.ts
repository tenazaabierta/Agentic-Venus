import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("db schema includes user_push_subscriptions table for browser push endpoints", () => {
  const file = path.join(process.cwd(), "src/lib/db.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /CREATE TABLE IF NOT EXISTS user_push_subscriptions/);
  assert.match(source, /subscription_json JSONB NOT NULL/);
  assert.match(source, /UNIQUE\(user_id, endpoint\)/);
  assert.match(source, /idx_user_push_subscriptions_user_endpoint_unique/);
});

test("push helper validates VAPID config and stores subscriptions server-side", () => {
  const file = path.join(process.cwd(), "src/lib/push.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /webpush\.setVapidDetails/);
  assert.match(source, /parsePushSubscription/);
  assert.match(source, /upsertUserPushSubscription/);
  assert.match(source, /sendUserPushNotificationBestEffort/);
  assert.match(source, /statusCode === 404 \|\| statusCode === 410/);
});

test("push API route exposes public key and subscribe/unsubscribe endpoints with auth", () => {
  const file = path.join(process.cwd(), "app/api/me/notifications/push/route.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /export async function GET/);
  assert.match(source, /export async function POST/);
  assert.match(source, /export async function DELETE/);
  assert.match(source, /requireAuthAction/);
  assert.match(source, /requireAuth\(req\)/);
  assert.match(source, /push_not_configured/);
});

test("user dashboard wires push controls in actions settings", () => {
  const file = path.join(process.cwd(), "app/components/UserDashboard.tsx");
  const source = readFileSync(file, "utf8");

  assert.match(source, /enableWebPushForCurrentDevice/);
  assert.match(source, /disableWebPushForCurrentDevice/);
  assert.match(source, /loadPushStatus/);
  assert.match(source, /t\.settings\.pushTitle/);
  assert.match(source, /t\.settings\.pushEnable/);
});

test("service worker handles push payloads and notification click navigation", () => {
  const file = path.join(process.cwd(), "public/sw.js");
  const source = readFileSync(file, "utf8");

  assert.match(source, /addEventListener\("push"/);
  assert.match(source, /showNotification/);
  assert.match(source, /addEventListener\("notificationclick"/);
  assert.match(source, /openWindow/);
});
