import { NextRequest, NextResponse } from "next/server";
import { clearAuthCookie } from "@/lib/auth";
import { requireSameOrigin } from "@/lib/csrf";
import { clearPasskeyChallenge, clearPasskeyRestoreSession } from "@/lib/passkeys";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const csrf = requireSameOrigin(req);
  if (!csrf.ok) return csrf.res;
  clearAuthCookie();
  clearPasskeyChallenge();
  clearPasskeyRestoreSession();
  return NextResponse.redirect(new URL("/login", req.url), { status: 303 });
}
