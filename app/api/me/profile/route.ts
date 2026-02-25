import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAuthAction } from "@/lib/routeAuth";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";

function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9_.-]/g, "");
}

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;
  const ip = getClientIp(req);
  const limiter = await consumeRateLimitDistributed(`me-profile:${Number(auth.auth.uid)}:${ip}`, {
    max: 30,
    windowMs: 10 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }

  const body = await readBody(req);
  const name = String(body.name ?? "").trim() || null;
  const hasUsername = Object.prototype.hasOwnProperty.call(body, "username");
  const usernameRaw = hasUsername ? String(body.username ?? "").trim() : "";
  const username = hasUsername ? (usernameRaw ? normalizeUsername(usernameRaw) : null) : null;
  const preferredLang = String(body.preferredLang ?? "").trim().toLowerCase();
  const lang = preferredLang === "es" || preferredLang === "en" ? preferredLang : null;

  if (hasUsername && usernameRaw && !username) {
    return NextResponse.json({ error: "invalid username" }, { status: 400 });
  }

  const pool = getPool();
  try {
    await pool.query(
      `UPDATE users
       SET name = $1,
           username = CASE WHEN $2::boolean THEN $3 ELSE username END,
           preferred_lang = COALESCE($4, preferred_lang)
       WHERE id = $5`,
      [name, hasUsername, username, lang, auth.auth.uid],
    );
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    if (String(e?.code) === "23505") {
      return NextResponse.json({ error: "username already in use" }, { status: 409 });
    }
    throw e;
  }
}
