import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { requireSameOrigin } from "@/lib/csrf";

function toNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const csrf = requireSameOrigin(req);
  if (!csrf.ok) return csrf.res;
  // Disabled by default to reduce Function Invocations on free tier.
  // Enable explicitly with VITALS_SERVER_ENABLED=1.
  if (process.env.VITALS_SERVER_ENABLED !== "1") {
    return NextResponse.json({ ok: true, disabled: true }, { status: 202 });
  }

  try {
    await ensureSchema();
    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    const name = String(body.name ?? "");
    const value = toNum(body.value);
    if (!name || !Number.isFinite(value)) {
      return NextResponse.json({ ok: false }, { status: 400 });
    }

    const pool = getPool();
    await pool.query(
      `INSERT INTO web_vitals_events
         (metric_name, metric_value, rating, delta, metric_id, path, user_agent, is_mobile)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        name,
        value,
        body.rating ? String(body.rating) : null,
        toNum(body.delta),
        body.id ? String(body.id) : null,
        body.path ? String(body.path) : null,
        body.ua ? String(body.ua).slice(0, 400) : null,
        Boolean(body.isMobile),
      ],
    );

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
