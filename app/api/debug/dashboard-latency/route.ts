import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { requireAuth } from "@/lib/routeAuth";
import { buildUserMePayload } from "@/lib/userDashboard";
import { getDashboardPriceSnapshot } from "@/lib/lybiPriceSnapshot";
import { getCompositionSnapshotFromDbFirst } from "@/lib/lybiCompositionSnapshot";

export const dynamic = "force-dynamic";

type TimingResult = {
  name: string;
  ok: boolean;
  ms: number;
  error?: string;
};

async function measure<T>(name: string, fn: () => Promise<T>): Promise<{ result: TimingResult; value: T | null }> {
  const startedAt = Date.now();
  try {
    const value = await fn();
    return {
      result: { name, ok: true, ms: Date.now() - startedAt },
      value,
    };
  } catch (err) {
    return {
      result: {
        name,
        ok: false,
        ms: Date.now() - startedAt,
        error: err instanceof Error ? err.message : "unknown_error",
      },
      value: null,
    };
  }
}

export async function GET(req: NextRequest) {
  const debugEnabled = process.env.DEBUG_API_ENABLED === "1";
  if (process.env.NODE_ENV === "production" && !debugEnabled) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const routeStartedAt = Date.now();
  const timings: TimingResult[] = [];

  const schema = await measure("ensureSchema", async () => {
    await ensureSchema();
    return true;
  });
  timings.push(schema.result);

  const auth = await measure("requireAuth", async () => requireAuth(req));
  timings.push(auth.result);
  if (!auth.value?.ok) {
    return auth.value?.res ?? NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  if (auth.value.auth.role !== "ADMIN") {
    return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  }

  const uid = Number(auth.value.auth.uid);
  const pool = getPool();

  const [dbPing, navLatest, mePayload, priceSnapshot, compositionSnapshot] = await Promise.all([
    measure("db:select_1", async () => {
      await pool.query("SELECT 1");
      return true;
    }),
    measure("db:latest_nav", async () => {
      return await pool.query(
        `SELECT nav_usd, nav_date
         FROM fund_nav
         WHERE fund='LYBI'
         ORDER BY nav_date DESC
         LIMIT 1`,
      );
    }),
    measure("buildUserMePayload", async () => await buildUserMePayload(uid)),
    measure("getDashboardPriceSnapshot", async () => await getDashboardPriceSnapshot()),
    measure("getCompositionSnapshotFromDbFirst", async () => await getCompositionSnapshotFromDbFirst()),
  ]);

  timings.push(dbPing.result, navLatest.result, mePayload.result, priceSnapshot.result, compositionSnapshot.result);

  return NextResponse.json(
    {
      ok: true,
      totalMs: Date.now() - routeStartedAt,
      now: new Date().toISOString(),
      timings,
      summary: {
        meOk: mePayload.result.ok,
        priceOk: priceSnapshot.result.ok,
        compositionOk: compositionSnapshot.result.ok,
      },
    },
    { headers: { "Cache-Control": "private, no-store, max-age=0" } },
  );
}

