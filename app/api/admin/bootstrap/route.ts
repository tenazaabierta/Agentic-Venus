import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { getEnv } from "@/lib/env";
import { hashPin } from "@/lib/crypto";
import { createToken, setAuthCookie } from "@/lib/auth";
import { requireSameOrigin } from "@/lib/csrf";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const csrf = requireSameOrigin(req);
  if (!csrf.ok) return csrf.res;
  await ensureSchema();
  const ip = getClientIp(req);
  const limiter = await consumeRateLimitDistributed(`admin-bootstrap:${ip}`, {
    max: 12,
    windowMs: 10 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }
  const env = getEnv();
  const bootstrapEnabled = env.ADMIN_BOOTSTRAP_ENABLED === "1" || process.env.NODE_ENV !== "production";
  if (!bootstrapEnabled) {
    return NextResponse.json({ error: "bootstrap_disabled" }, { status: 403 });
  }

  const body = await readBody(req);

  const setupKey = String(body.setupKey ?? "").trim();
  if (setupKey !== env.ADMIN_SETUP_KEY) {
    return NextResponse.json({ error: "Invalid setup key" }, { status: 401 });
  }

  const phone = String(body.phone ?? "").trim();
  const pin = String(body.pin ?? "").trim();
  const name = String(body.name ?? "").trim() || null;

  if (!phone || !pin) return NextResponse.json({ error: "phone and pin required" }, { status: 400 });

  const pool = getPool();

  // Allow bootstrap only if there is no admin user yet.
  const existingAdmins = await pool.query("SELECT id FROM users WHERE role='ADMIN' LIMIT 1");
  if (existingAdmins.rowCount && existingAdmins.rowCount > 0) {
    return NextResponse.json({ error: "Admin already exists" }, { status: 409 });
  }

  const pinHash = hashPin(pin);

  const result = await pool.query(
    "INSERT INTO users (phone, name, pin_hash, role) VALUES ($1,$2,$3,'ADMIN') RETURNING id, phone, role",
    [phone, name, pinHash],
  );
  const admin = result.rows[0];
  await pool.query(
    `UPDATE users
     SET referral_code = COALESCE(NULLIF(referral_code, ''), $1)
     WHERE id = $2`,
    [`CB${Number(admin.id)}`, Number(admin.id)],
  );

  const token = await createToken({ uid: Number(admin.id), role: "ADMIN", phone: admin.phone });
  setAuthCookie(token);

  return NextResponse.redirect(new URL("/admin", req.url), { status: 303 });
}
