import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAdmin, requireAdminAction } from "@/lib/routeAuth";
import { fetchAdaUsdPrice } from "@/lib/mayz";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.res;

  const pool = getPool();
  const nav = (await pool.query(`
    SELECT fund, nav_date, nav_usd
    FROM fund_nav
    WHERE fund='LYBI'
    ORDER BY nav_date DESC
    LIMIT 180;
  `)).rows;

  return NextResponse.json({ nav });
}

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAdminAction(req);
  if (!auth.ok) return auth.res;

  const body = await readBody(req);
  const date = String(body.date ?? "").trim();
  const navUsdRaw = String(body.navUsd ?? "").trim();
  const navAdaRaw = String(body.navAda ?? "").trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: "date must be YYYY-MM-DD" }, { status: 400 });
  }

  let nav: number;
  if (navAdaRaw && !navUsdRaw) {
    // Admin entered ADA price → auto-compute USD using live rate
    const navAdaNum = Number(navAdaRaw);
    if (!Number.isFinite(navAdaNum) || navAdaNum <= 0) {
      return NextResponse.json({ error: "navAda must be > 0" }, { status: 400 });
    }
    const adaUsd = await fetchAdaUsdPrice().catch(() => null);
    if (!adaUsd || adaUsd <= 0) {
      return NextResponse.json({ error: "Could not fetch ADA/USD rate. Enter USD directly." }, { status: 503 });
    }
    nav = navAdaNum * adaUsd;
  } else {
    const navUsdNum = Number(navUsdRaw);
    if (!Number.isFinite(navUsdNum) || navUsdNum <= 0) {
      return NextResponse.json({ error: "navUsd must be > 0" }, { status: 400 });
    }
    nav = navUsdNum;
  }

  const pool = getPool();
  await pool.query(
    `INSERT INTO fund_nav (fund, nav_usd, nav_date)
     VALUES ('LYBI',$1,$2)
     ON CONFLICT (fund, nav_date) DO UPDATE SET nav_usd=EXCLUDED.nav_usd`,
    [nav, date],
  );

  return NextResponse.redirect(new URL("/admin", req.url), { status: 303 });
}
