import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { verifyPin } from "@/lib/crypto";
import { createToken, setAuthCookie } from "@/lib/auth";
import { recordAuthEvent } from "@/lib/authEvents";
import { requireSameOrigin } from "@/lib/csrf";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const csrf = requireSameOrigin(req);
  if (!csrf.ok) return csrf.res;
  await ensureSchema();
  const body = await readBody(req);
  const username = String(body.username ?? "").trim();
  const password = String(body.password ?? "").trim();
  const ip = getClientIp(req);
  const limiter = await consumeRateLimitDistributed(`admin-login:${ip}:${username.toLowerCase() || "unknown"}`, {
    max: 8,
    windowMs: 5 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.redirect(new URL("/admin/login?status=error&message=too_many_attempts", req.url), { status: 303 });
  }

  if (!username || !password) {
    return NextResponse.redirect(new URL("/admin/login?status=error&message=missing_credentials", req.url), { status: 303 });
  }

  const pool = getPool();
  const user = (await pool.query(
    `SELECT id, phone, role, pin_hash
     FROM users
     WHERE role = 'ADMIN'
       AND LOWER(username) = LOWER($1)
     LIMIT 1`,
    [username],
  )).rows[0];

  if (!user) {
    await recordAuthEvent({
      req,
      method: "PIN",
      succeeded: false,
      identifier: username,
      failureReason: "admin_not_found",
    }).catch(() => undefined);
    return NextResponse.redirect(new URL("/admin/login?status=error&message=invalid_credentials", req.url), { status: 303 });
  }

  if (!verifyPin(password, String(user.pin_hash ?? ""))) {
    await recordAuthEvent({
      req,
      method: "PIN",
      succeeded: false,
      identifier: username,
      userId: Number(user.id),
      failureReason: "invalid_password",
    }).catch(() => undefined);
    return NextResponse.redirect(new URL("/admin/login?status=error&message=invalid_credentials", req.url), { status: 303 });
  }

  const token = await createToken({
    uid: Number(user.id),
    role: "ADMIN",
    phone: String(user.phone ?? "ADMIN"),
  });
  setAuthCookie(token);
  await recordAuthEvent({
    req,
    method: "PIN",
    succeeded: true,
    identifier: username,
    userId: Number(user.id),
  }).catch(() => undefined);

  return NextResponse.redirect(new URL("/admin", req.url), { status: 303 });
}
