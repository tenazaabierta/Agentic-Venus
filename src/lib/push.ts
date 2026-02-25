import webpush from "web-push";
import { getPool } from "./db";

type PushSubscriptionKeys = {
  p256dh: string;
  auth: string;
};

export type PushSubscriptionInput = {
  endpoint: string;
  expirationTime: number | null;
  keys: PushSubscriptionKeys;
};

export type PushNotificationPayload = {
  title: string;
  body?: string | null;
  url?: string;
  tag?: string;
  data?: Record<string, unknown>;
};

let vapidConfigured: boolean | null = null;
let runtimeGeneratedVapid:
  | { publicKey: string; privateKey: string; subject: string }
  | null = null;

function getPushConfig() {
  const publicKey = String(process.env.PUSH_VAPID_PUBLIC_KEY ?? "").trim();
  const privateKey = String(process.env.PUSH_VAPID_PRIVATE_KEY ?? "").trim();
  const subject = String(process.env.PUSH_VAPID_SUBJECT ?? "mailto:admin@cashbridge.local").trim();
  if (publicKey && privateKey) {
    return { publicKey, privateKey, subject };
  }
  // Runtime fallback to avoid a dead UX when VAPID env vars are missing.
  // Production should still define stable PUSH_VAPID_* env vars.
  if (!runtimeGeneratedVapid) {
    try {
      const generated = webpush.generateVAPIDKeys();
      runtimeGeneratedVapid = {
        publicKey: generated.publicKey,
        privateKey: generated.privateKey,
        subject,
      };
    } catch {
      runtimeGeneratedVapid = null;
    }
  }
  return runtimeGeneratedVapid ?? { publicKey: "", privateKey: "", subject };
}

function ensureVapidConfigured(): boolean {
  if (vapidConfigured !== null) return vapidConfigured;
  const cfg = getPushConfig();
  if (!cfg.publicKey || !cfg.privateKey) {
    vapidConfigured = false;
    return vapidConfigured;
  }
  try {
    webpush.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
    vapidConfigured = true;
    return true;
  } catch {
    vapidConfigured = false;
    return false;
  }
}

export function isWebPushConfigured(): boolean {
  return ensureVapidConfigured();
}

export function getWebPushPublicKey(): string | null {
  const cfg = getPushConfig();
  if (!cfg.publicKey) return null;
  return cfg.publicKey;
}

function normalizeSubscription(input: unknown): PushSubscriptionInput | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const endpoint = String(raw.endpoint ?? "").trim();
  const expirationTimeRaw = raw.expirationTime;
  const expirationTime = expirationTimeRaw == null ? null : Number(expirationTimeRaw);
  const keysRaw = raw.keys;
  if (!keysRaw || typeof keysRaw !== "object") return null;
  const keysObj = keysRaw as Record<string, unknown>;
  const p256dh = String(keysObj.p256dh ?? "").trim();
  const auth = String(keysObj.auth ?? "").trim();
  if (!endpoint || !p256dh || !auth) return null;
  if (!endpoint.startsWith("https://")) return null;
  return {
    endpoint,
    expirationTime: Number.isFinite(expirationTime) ? expirationTime : null,
    keys: { p256dh, auth },
  };
}

export function parsePushSubscription(input: unknown): PushSubscriptionInput | null {
  return normalizeSubscription(input);
}

export async function upsertUserPushSubscription(args: {
  userId: number;
  subscription: PushSubscriptionInput;
  userAgent?: string | null;
}): Promise<void> {
  const pool = getPool();
  await pool.query(
    `INSERT INTO user_push_subscriptions
       (user_id, endpoint, subscription_json, user_agent, updated_at, disabled_at, last_error, last_error_at)
     VALUES ($1, $2, $3::jsonb, $4, now(), NULL, NULL, NULL)
     ON CONFLICT (user_id, endpoint)
     DO UPDATE SET
       subscription_json = EXCLUDED.subscription_json,
       user_agent = EXCLUDED.user_agent,
       updated_at = now(),
       disabled_at = NULL,
       last_error = NULL,
       last_error_at = NULL`,
    [
      args.userId,
      args.subscription.endpoint,
      JSON.stringify(args.subscription),
      args.userAgent ? String(args.userAgent).slice(0, 400) : null,
    ],
  );
}

export async function disableUserPushSubscription(args: {
  userId: number;
  endpoint?: string | null;
  all?: boolean;
}): Promise<number> {
  const pool = getPool();
  if (args.all) {
    const result = await pool.query(
      `UPDATE user_push_subscriptions
       SET disabled_at = COALESCE(disabled_at, now()),
           updated_at = now()
       WHERE user_id = $1
         AND disabled_at IS NULL`,
      [args.userId],
    );
    return Number(result.rowCount ?? 0);
  }
  const endpoint = String(args.endpoint ?? "").trim();
  if (!endpoint) return 0;
  const result = await pool.query(
    `UPDATE user_push_subscriptions
     SET disabled_at = COALESCE(disabled_at, now()),
         updated_at = now()
     WHERE user_id = $1
       AND endpoint = $2
       AND disabled_at IS NULL`,
    [args.userId, endpoint],
  );
  return Number(result.rowCount ?? 0);
}

async function markPushSendSuccess(userId: number, endpoint: string): Promise<void> {
  const pool = getPool();
  await pool.query(
    `UPDATE user_push_subscriptions
     SET last_success_at = now(),
         last_error = NULL,
         last_error_at = NULL,
         updated_at = now()
     WHERE user_id = $1
       AND endpoint = $2`,
    [userId, endpoint],
  );
}

async function markPushSendFailure(userId: number, endpoint: string, error: unknown, disable = false): Promise<void> {
  const pool = getPool();
  const message = error instanceof Error ? error.message : String(error ?? "push_send_failed");
  await pool.query(
    `UPDATE user_push_subscriptions
     SET last_error = $3,
         last_error_at = now(),
         updated_at = now(),
         disabled_at = CASE WHEN $4::boolean THEN COALESCE(disabled_at, now()) ELSE disabled_at END
     WHERE user_id = $1
       AND endpoint = $2`,
    [userId, endpoint, message.slice(0, 500), disable],
  );
}

function sanitizePushUrl(input: string | undefined): string {
  if (!input) return "/dashboard";
  try {
    const u = new URL(input, "https://cashbridge.local");
    if (u.origin !== "https://cashbridge.local") return "/dashboard";
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return "/dashboard";
  }
}

function toWebPushPayload(payload: PushNotificationPayload): string {
  const body = {
    title: String(payload.title || "Cashbridge"),
    body: payload.body ? String(payload.body).slice(0, 180) : "",
    tag: payload.tag ? String(payload.tag).slice(0, 80) : "cashbridge-activity",
    url: sanitizePushUrl(payload.url),
    data: payload.data && typeof payload.data === "object" ? payload.data : {},
  };
  return JSON.stringify(body);
}

async function getEnabledSubscriptions(userId: number): Promise<Array<{ endpoint: string; subscription: PushSubscriptionInput }>> {
  const pool = getPool();
  const rows = (await pool.query(
    `SELECT endpoint, subscription_json
     FROM user_push_subscriptions
     WHERE user_id = $1
       AND disabled_at IS NULL
     ORDER BY updated_at DESC
     LIMIT 12`,
    [userId],
  )).rows;
  const out: Array<{ endpoint: string; subscription: PushSubscriptionInput }> = [];
  for (const row of rows) {
    const endpoint = String(row.endpoint ?? "").trim();
    const parsed = normalizeSubscription(row.subscription_json);
    if (!endpoint || !parsed) continue;
    out.push({ endpoint, subscription: parsed });
  }
  return out;
}

export async function getUserPushSubscriptionStats(userId: number): Promise<{ enabled: number; total: number }> {
  const pool = getPool();
  const row = (await pool.query(
    `SELECT
       COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE disabled_at IS NULL)::int AS enabled
     FROM user_push_subscriptions
     WHERE user_id = $1`,
    [userId],
  )).rows[0];
  return {
    enabled: Math.max(0, Number(row?.enabled ?? 0)),
    total: Math.max(0, Number(row?.total ?? 0)),
  };
}

export async function sendUserPushNotificationBestEffort(userId: number, payload: PushNotificationPayload): Promise<void> {
  if (!ensureVapidConfigured()) return;
  const subs = await getEnabledSubscriptions(userId).catch(() => []);
  if (!subs.length) return;
  const body = toWebPushPayload(payload);

  await Promise.all(subs.map(async (sub) => {
    try {
      await webpush.sendNotification(sub.subscription as webpush.PushSubscription, body, {
        TTL: 60,
        urgency: "normal",
      });
      await markPushSendSuccess(userId, sub.endpoint).catch(() => undefined);
    } catch (err: any) {
      const statusCode = Number(err?.statusCode ?? err?.status ?? 0);
      const disable = statusCode === 404 || statusCode === 410;
      await markPushSendFailure(userId, sub.endpoint, err, disable).catch(() => undefined);
    }
  }));
}
