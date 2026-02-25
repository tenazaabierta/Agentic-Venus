import { NextRequest, NextResponse } from "next/server";
import { refreshLybiPriceNow } from "@/lib/lybiHourlyRefresh";

export const dynamic = "force-dynamic";

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;

  // Accept the secret only via Authorization header (Bearer scheme).
  // Never read it from query parameters: query strings appear in server access
  // logs, CDN logs, browser history, and Referer headers — all of which would
  // leak the secret to third parties.
  const auth = req.headers.get("authorization") ?? "";
  return auth === `Bearer ${secret}`;
}

function unauthorized(): NextResponse {
  return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
}

async function handle(req: NextRequest): Promise<NextResponse> {
  if (!isAuthorized(req)) return unauthorized();

  const refreshed = await refreshLybiPriceNow().catch(() => null);
  if (!refreshed) {
    return NextResponse.json(
      { ok: false, error: "refresh_failed" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }

  const status = refreshed.ok ? 200 : 502;
  return NextResponse.json(
    {
      ok: refreshed.ok,
      navAda: refreshed.navAda,
      adaUsd: refreshed.adaUsd,
      navUsd: refreshed.navUsd,
      liveSourceUsed: refreshed.liveSourceUsed,
      fallbackUsed: refreshed.fallbackUsed,
      message: refreshed.message,
      refreshedAt: refreshed.refreshedAt,
    },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(req: NextRequest) {
  const allowGet = process.env.CRON_ALLOW_GET === "1";
  if (process.env.NODE_ENV === "production" && !allowGet) {
    return NextResponse.json({ ok: false, error: "method_not_allowed" }, { status: 405 });
  }
  return handle(req);
}

export async function POST(req: NextRequest) {
  return handle(req);
}
