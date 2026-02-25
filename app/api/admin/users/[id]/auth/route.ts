import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAdminAction } from "@/lib/routeAuth";

export const dynamic = "force-dynamic";

type AdminAuthAction =
  | "revoke_passkeys"
  | "delete_user"
  | "set_ambassador_on"
  | "set_ambassador_off";

function isAction(value: string): value is AdminAuthAction {
  return (
    value === "revoke_passkeys"
    || value === "delete_user"
    || value === "set_ambassador_on"
    || value === "set_ambassador_off"
  );
}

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
  const actionRaw = String(body.action ?? "").trim();
  if (!isAction(actionRaw)) {
    return redirectWithStatus(req, "error", "invalid_auth_action");
  }
  if (actionRaw === "delete_user" && userId === Number(auth.auth.uid)) {
    return redirectWithStatus(req, "error", "cannot_delete_current_admin");
  }

  const pool = getPool();
  if (actionRaw === "revoke_passkeys") {
    await pool.query(`DELETE FROM user_passkeys WHERE user_id = $1`, [userId]);
    return redirectWithStatus(req, "ok", `All passkeys revoked for user ${userId}`);
  }

  if (actionRaw === "set_ambassador_on" || actionRaw === "set_ambassador_off") {
    const isAmbassador = actionRaw === "set_ambassador_on";
    const updated = await pool.query(
      `UPDATE users
       SET is_ambassador = $2
       WHERE id = $1
       RETURNING id`,
      [userId, isAmbassador],
    );
    if ((updated.rowCount ?? 0) <= 0) {
      return redirectWithStatus(req, "error", `User ${userId} not found`);
    }
    return redirectWithStatus(
      req,
      "ok",
      `User ${userId} ${isAmbassador ? "enabled" : "disabled"} as ambassador`,
    );
  }

  const deleted = await pool.query(
    `DELETE FROM users
     WHERE id = $1
     RETURNING id`,
    [userId],
  );
  if ((deleted.rowCount ?? 0) <= 0) {
    return redirectWithStatus(req, "error", `User ${userId} not found`);
  }
  return redirectWithStatus(req, "ok", `User ${userId} deleted`);
}
