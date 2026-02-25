import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAdmin, requireAdminAction } from "@/lib/routeAuth";
import { hashPin } from "@/lib/crypto";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.res;

  const pool = getPool();
  const users = (await pool.query(`
    SELECT u.id, u.phone, u.name, u.username, u.role, u.admin_note, u.is_ambassador,
           (SELECT address FROM wallets w WHERE w.user_id=u.id ORDER BY w.id DESC LIMIT 1) AS address
    FROM users u
    ORDER BY u.id DESC
    LIMIT 100;
  `)).rows;

  return NextResponse.json({ users });
}

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAdminAction(req);
  if (!auth.ok) return auth.res;

  const body = await readBody(req);
  const phone = String(body.phone ?? "").trim();
  const pin = String(body.pin ?? "").trim();
  const name = String(body.name ?? "").trim() || null;
  const username = String(body.username ?? "").trim().toLowerCase() || null;

  if (!phone || !pin) return NextResponse.json({ error: "phone and pin required" }, { status: 400 });

  const pool = getPool();
  const pinHash = hashPin(pin);

  try {
    const inserted = await pool.query(
      "INSERT INTO users (phone, name, username, pin_hash, role) VALUES ($1,$2,$3,$4,'USER') RETURNING id",
      [phone, name, username, pinHash],
    );
    const id = Number(inserted.rows[0].id);
    await pool.query(
      `UPDATE users
       SET referral_code = COALESCE(NULLIF(referral_code, ''), $1)
       WHERE id = $2`,
      [`CB${id}`, id],
    );
  } catch (e: any) {
    // Unique violation
    if (String(e?.code) === "23505") return NextResponse.json({ error: "User already exists" }, { status: 409 });
    throw e;
  }

  return NextResponse.redirect(new URL("/admin", req.url), { status: 303 });
}
