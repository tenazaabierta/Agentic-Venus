import { NextRequest, NextResponse } from "next/server";
import { ensureSchema } from "@/lib/db";
import { requireAuth } from "@/lib/routeAuth";
import { buildUserMePayload } from "@/lib/userDashboard";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";
import { reconcilePendingWithdrawsBestEffort } from "@/lib/withdrawState";

export const dynamic = "force-dynamic";

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function GET(req: NextRequest) {
  try {
    await ensureSchema().catch(() => undefined);
    const r = await requireAuth(req);
    if (!r.ok) return r.res;
    const ip = getClientIp(req);
    const limiter = await consumeRateLimitDistributed(`me:${Number(r.auth.uid)}:${ip}`, {
      max: 240,
      windowMs: 60 * 1000,
    });
    if (!limiter.allowed) {
      return NextResponse.json({ error: "too_many_requests" }, { status: 429 });
    }
    const forceRefresh = req.nextUrl.searchParams.get("refresh") === "1";
    if (forceRefresh) {
      await withTimeout(reconcilePendingWithdrawsBestEffort({ limit: 8 }), 1200).catch(() => undefined);
    }

    const payload = await buildUserMePayload(
      Number(r.auth.uid),
      { forceBalanceRefresh: forceRefresh },
    ).catch(() => null);
    if (payload) {
      return NextResponse.json(payload, {
        headers: { "Cache-Control": "private, no-store, max-age=0" },
      });
    }
    return NextResponse.json(
      {
        user: {
          id: Number(r.auth.uid),
          phone: String(r.auth.phone ?? ""),
          name: null,
          username: null,
          preferred_lang: "en",
          role: String(r.auth.role ?? "USER"),
          bonus_usd: 0,
        },
        wallet: null,
        lybi: "0",
        adaLovelace: "0",
        ada: 0,
        nav: null,
        valueUsd: 0,
        bonusUsd: 0,
        totalUsd: 0,
        apr: null,
        growthDailyRate: null,
        notificationsUnread: 0,
        notifications: [],
        activity: [],
        degraded: true,
      },
      { headers: { "Cache-Control": "private, no-store, max-age=0" } },
    );
  } catch (err) {
    return NextResponse.json(
      { error: "INTERNAL_ERROR" },
      { status: 500 },
    );
  }
}
