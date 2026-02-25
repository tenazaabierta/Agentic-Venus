import { NextRequest, NextResponse } from "next/server";
import { ensureSchema } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAuth, requireAuthAction } from "@/lib/routeAuth";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";
import {
  disableUserPushSubscription,
  getUserPushSubscriptionStats,
  getWebPushPublicKey,
  isWebPushConfigured,
  parsePushSubscription,
  upsertUserPushSubscription,
} from "@/lib/push";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  await ensureSchema().catch(() => undefined);
  const auth = await requireAuth(req);
  if (!auth.ok) return auth.res;

  const userId = Number(auth.auth.uid);
  const stats = await getUserPushSubscriptionStats(userId).catch(() => ({ enabled: 0, total: 0 }));
  return NextResponse.json({
    configured: isWebPushConfigured(),
    publicKey: getWebPushPublicKey(),
    enabledSubscriptions: stats.enabled,
    totalSubscriptions: stats.total,
  }, {
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  });
}

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;

  const ip = getClientIp(req);
  const limiter = await consumeRateLimitDistributed(`me-push-subscribe:${Number(auth.auth.uid)}:${ip}`, {
    max: 60,
    windowMs: 10 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }

  if (!isWebPushConfigured()) {
    return NextResponse.json({ error: "push_not_configured" }, { status: 503 });
  }

  const body = await readBody(req);
  const subscription = parsePushSubscription(body.subscription);
  if (!subscription) {
    return NextResponse.json({ error: "invalid_push_subscription" }, { status: 400 });
  }

  await upsertUserPushSubscription({
    userId: Number(auth.auth.uid),
    subscription,
    userAgent: req.headers.get("user-agent"),
  });
  const stats = await getUserPushSubscriptionStats(Number(auth.auth.uid)).catch(() => ({ enabled: 0, total: 0 }));

  return NextResponse.json({ ok: true, enabledSubscriptions: stats.enabled, totalSubscriptions: stats.total });
}

export async function DELETE(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;

  const ip = getClientIp(req);
  const limiter = await consumeRateLimitDistributed(`me-push-unsubscribe:${Number(auth.auth.uid)}:${ip}`, {
    max: 60,
    windowMs: 10 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }

  const body = await readBody(req);
  const endpoint = String(body.endpoint ?? "").trim();
  const all = body.all === true || String(body.all ?? "").trim() === "1";
  const updated = await disableUserPushSubscription({
    userId: Number(auth.auth.uid),
    endpoint: endpoint || null,
    all,
  });
  const stats = await getUserPushSubscriptionStats(Number(auth.auth.uid)).catch(() => ({ enabled: 0, total: 0 }));
  return NextResponse.json({ ok: true, updated, enabledSubscriptions: stats.enabled, totalSubscriptions: stats.total });
}
