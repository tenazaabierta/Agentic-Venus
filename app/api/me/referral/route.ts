import { NextRequest, NextResponse } from "next/server";
import { ensureSchema } from "@/lib/db";
import { requireAuth } from "@/lib/routeAuth";
import { getReferralPayload } from "@/lib/referral";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuth(req);
  if (!auth.ok) return auth.res;

  const origin = new URL(req.url).origin;
  const payload = await getReferralPayload(Number(auth.auth.uid), origin);
  if (!payload) return NextResponse.json({ error: "user not found" }, { status: 404 });

  return NextResponse.json(payload);
}
