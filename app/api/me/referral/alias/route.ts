import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAuthAction } from "@/lib/routeAuth";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

const MAX_ALIAS_LENGTH = 80;

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;

  const ip = getClientIp(req);
  const limiter = await consumeRateLimitDistributed(`me-referral-alias:${Number(auth.auth.uid)}:${ip}`, {
    max: 60,
    windowMs: 10 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }

  const body = await readBody(req);
  const referredUserId = Number(body.referredUserId ?? NaN);
  if (!Number.isFinite(referredUserId) || referredUserId <= 0) {
    return NextResponse.json({ error: "invalid_referred_user_id" }, { status: 400 });
  }
  const aliasRaw = String(body.alias ?? "").trim();
  if (aliasRaw.length > MAX_ALIAS_LENGTH) {
    return NextResponse.json({ error: "alias_too_long" }, { status: 400 });
  }

  const pool = getPool();
  const ownerUserId = Number(auth.auth.uid);
  const access = (await pool.query(
    `WITH RECURSIVE referral_tree AS (
       SELECT id, referred_by, 1 AS depth
       FROM users
       WHERE referred_by = $1
       UNION ALL
       SELECT u.id, u.referred_by, rt.depth + 1
       FROM users u
       JOIN referral_tree rt ON u.referred_by = rt.id
       WHERE rt.depth < 2
     )
     SELECT 1
     FROM referral_tree
     WHERE id = $2
     LIMIT 1`,
    [ownerUserId, referredUserId],
  )).rows[0];
  if (!access) {
    return NextResponse.json({ error: "referred_user_not_accessible" }, { status: 403 });
  }

  if (!aliasRaw) {
    await pool.query(
      `DELETE FROM user_referral_aliases
       WHERE owner_user_id = $1
         AND referred_user_id = $2`,
      [ownerUserId, referredUserId],
    );
    return NextResponse.json({ ok: true, alias: null });
  }

  await pool.query(
    `INSERT INTO user_referral_aliases (owner_user_id, referred_user_id, alias, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (owner_user_id, referred_user_id)
     DO UPDATE SET
       alias = EXCLUDED.alias,
       updated_at = now()`,
    [ownerUserId, referredUserId, aliasRaw],
  );

  return NextResponse.json({ ok: true, alias: aliasRaw });
}
