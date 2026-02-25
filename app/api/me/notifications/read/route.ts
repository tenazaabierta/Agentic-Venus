import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAuthAction } from "@/lib/routeAuth";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;

  const ip = getClientIp(req);
  const limiter = await consumeRateLimitDistributed(`me-notifications-read:${Number(auth.auth.uid)}:${ip}`, {
    max: 120,
    windowMs: 10 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }

  const body = await readBody(req);
  const markAll = body.all === true || String(body.all ?? "").trim() === "1";
  const notificationId = Number(body.id ?? NaN);
  if (!markAll && (!Number.isFinite(notificationId) || notificationId <= 0)) {
    return NextResponse.json({ error: "invalid_notification_id" }, { status: 400 });
  }

  const pool = getPool();
  const userId = Number(auth.auth.uid);

  let updated = 0;
  if (markAll) {
    const result = await pool.query(
      `UPDATE user_notifications
       SET read_at = COALESCE(read_at, now())
       WHERE user_id = $1
         AND read_at IS NULL`,
      [userId],
    );
    updated = Number(result.rowCount ?? 0);
  } else {
    const result = await pool.query(
      `UPDATE user_notifications
       SET read_at = COALESCE(read_at, now())
       WHERE user_id = $1
         AND id = $2
         AND read_at IS NULL`,
      [userId, notificationId],
    );
    updated = Number(result.rowCount ?? 0);
  }

  const unreadRow = (await pool.query(
    `SELECT COUNT(*)::int AS count
     FROM user_notifications
     WHERE user_id = $1
       AND read_at IS NULL`,
    [userId],
  )).rows[0];

  return NextResponse.json({
    ok: true,
    updated,
    unread: Math.max(0, Number(unreadRow?.count ?? 0)),
  });
}
