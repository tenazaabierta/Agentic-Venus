import { NextRequest } from "next/server";
import { getAuthCookie, verifyToken } from "./auth";
import { requireSameOrigin } from "./csrf";
import { json } from "./http";

export async function requireAuth(_req: NextRequest) {
  const token = getAuthCookie();
  if (!token) return { ok: false as const, res: json({ error: "UNAUTHENTICATED" }, { status: 401 }) };
  try {
    const auth = await verifyToken(token);
    return { ok: true as const, auth };
  } catch {
    return { ok: false as const, res: json({ error: "UNAUTHENTICATED" }, { status: 401 }) };
  }
}

export async function requireAdmin(req: NextRequest) {
  const r = await requireAuth(req);
  if (!r.ok) return r;
  if (r.auth.role !== "ADMIN") return { ok: false as const, res: json({ error: "FORBIDDEN" }, { status: 403 }) };
  return r;
}

export async function requireAuthAction(req: NextRequest) {
  const csrf = requireSameOrigin(req);
  if (!csrf.ok) return csrf;
  return await requireAuth(req);
}

export async function requireAdminAction(req: NextRequest) {
  const csrf = requireSameOrigin(req);
  if (!csrf.ok) return csrf;
  return await requireAdmin(req);
}
