import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { clearAuthCookie } from "@/lib/auth";
import { requireAuthAction } from "@/lib/routeAuth";
import { clearPasskeyChallenge, clearPasskeyRestoreSession } from "@/lib/passkeys";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

const PASSKEY_RECENT_WINDOW_MINUTES = 10;

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;

  const uid = Number(auth.auth.uid);
  if (!Number.isFinite(uid) || uid <= 0) {
    return NextResponse.json({ error: "invalid_user_id" }, { status: 400 });
  }

  const ip = getClientIp(req);
  const limiter = await consumeRateLimitDistributed(`account-delete:${uid}:${ip}`, {
    max: 5,
    windowMs: 15 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }

  const body = await readBody(req);
  const credentialId = String(body.credentialId ?? "").trim();
  if (!credentialId) {
    return NextResponse.json({ error: "credential_required" }, { status: 400 });
  }

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const passkeyRow = (await client.query(
      `SELECT id
       FROM user_passkeys
       WHERE user_id = $1
         AND credential_id = $2
         AND last_used_at IS NOT NULL
         AND last_used_at >= now() - ($3 || ' minutes')::interval
       LIMIT 1`,
      [uid, credentialId, PASSKEY_RECENT_WINDOW_MINUTES],
    )).rows[0];
    if (!passkeyRow) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "passkey_reauth_required" }, { status: 403 });
    }

    const deleted = await client.query(
      `DELETE FROM users
       WHERE id = $1
       RETURNING id`,
      [uid],
    );
    if ((deleted.rowCount ?? 0) <= 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "user_not_found" }, { status: 404 });
    }

    await client.query("COMMIT");
    clearAuthCookie();
    clearPasskeyChallenge();
    clearPasskeyRestoreSession();
    return NextResponse.json({ ok: true });
  } catch {
    await client.query("ROLLBACK");
    return NextResponse.json({ error: "account_delete_failed" }, { status: 500 });
  } finally {
    client.release();
  }
}
