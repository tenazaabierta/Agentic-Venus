import { NextRequest, NextResponse } from "next/server";
import { ensureSchema } from "@/lib/db";
import { runActivitySyncCronBatch } from "@/lib/activitySyncCron";

export const dynamic = "force-dynamic";

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const auth = req.headers.get("authorization") ?? "";
  return auth === `Bearer ${secret}`;
}

function unauthorized(): NextResponse {
  return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
}

async function handle(req: NextRequest): Promise<NextResponse> {
  if (!isAuthorized(req)) return unauthorized();
  await ensureSchema().catch(() => undefined);

  const batchRaw = Number(req.nextUrl.searchParams.get("batch") ?? NaN);
  const batchSize = Number.isFinite(batchRaw) ? Math.max(1, Math.min(20, Math.floor(batchRaw))) : undefined;
  const forceRaw = req.nextUrl.searchParams.get("force");
  const forceBalanceRefresh = forceRaw == null ? true : !(forceRaw === "0" || forceRaw.toLowerCase() === "false");

  const result = await runActivitySyncCronBatch({ batchSize, forceBalanceRefresh }).catch(() => null);
  if (!result) {
    return NextResponse.json({ ok: false, error: "sync_failed" }, { status: 500 });
  }
  const statusCode = result.failed > 0 ? 207 : 200;
  return NextResponse.json(result, { status: statusCode, headers: { "Cache-Control": "no-store" } });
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
