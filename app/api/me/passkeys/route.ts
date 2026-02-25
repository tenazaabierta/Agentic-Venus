import { NextRequest, NextResponse } from "next/server";
import { ensureSchema } from "@/lib/db";
import { requireAuth } from "@/lib/routeAuth";
import { countUserPasskeys, listUserPasskeysSummary } from "@/lib/passkeys";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuth(req);
  if (!auth.ok) return auth.res;

  const userId = Number(auth.auth.uid);
  const [count, items] = await Promise.all([
    countUserPasskeys(userId),
    listUserPasskeysSummary(userId).catch(() => []),
  ]);
  return NextResponse.json({ count, items });
}
