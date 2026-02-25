import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAuthAction } from "@/lib/routeAuth";
import { hashPin, verifyPin } from "@/lib/crypto";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;
  const ip = getClientIp(req);
  const limiter = await consumeRateLimitDistributed(`me-password:${Number(auth.auth.uid)}:${ip}`, {
    max: 8,
    windowMs: 10 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }

  const body = await readBody(req);
  const currentPin = String(body.currentPin ?? "").trim();
  const newPin = String(body.newPin ?? "").trim();

  if (!currentPin || !newPin) {
    return NextResponse.json({ error: "currentPin and newPin required" }, { status: 400 });
  }
  if (newPin.length < 4) {
    return NextResponse.json({ error: "newPin must have at least 4 characters" }, { status: 400 });
  }

  const pool = getPool();
  const user = (await pool.query(
    `SELECT pin_hash FROM users WHERE id = $1 LIMIT 1`,
    [auth.auth.uid],
  )).rows[0];
  if (!user) return NextResponse.json({ error: "user not found" }, { status: 404 });
  if (!verifyPin(currentPin, String(user.pin_hash))) {
    return NextResponse.json({ error: "current password is incorrect" }, { status: 401 });
  }

  await pool.query(
    `UPDATE users SET pin_hash = $1 WHERE id = $2`,
    [hashPin(newPin), auth.auth.uid],
  );
  return NextResponse.json({ ok: true });
}
