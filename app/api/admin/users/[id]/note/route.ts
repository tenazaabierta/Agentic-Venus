import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAdminAction } from "@/lib/routeAuth";

export const dynamic = "force-dynamic";

function redirectWithStatus(req: NextRequest, status: "ok" | "error", message: string) {
  const url = new URL("/admin", req.url);
  url.searchParams.set("authStatus", status);
  url.searchParams.set("authMessage", message.slice(0, 180));
  return NextResponse.redirect(url, { status: 303 });
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  await ensureSchema();
  const auth = await requireAdminAction(req);
  if (!auth.ok) return auth.res;

  const userId = Number(params.id);
  if (!Number.isFinite(userId)) {
    return redirectWithStatus(req, "error", "invalid_user_id");
  }

  const body = await readBody(req);
  const note = String(body.note ?? "").trim().slice(0, 2000);

  const pool = getPool();
  await pool.query(`UPDATE users SET admin_note = $1 WHERE id = $2`, [note || null, userId]);
  return redirectWithStatus(req, "ok", `Note updated for user ${userId}`);
}
