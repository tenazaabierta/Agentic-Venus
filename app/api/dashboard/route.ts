import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/routeAuth";
import { buildUserMePayload } from "@/lib/userDashboard";
import { getCompositionSnapshotFromDbFirst } from "@/lib/lybiCompositionSnapshot";
import { getDashboardPriceSnapshot } from "@/lib/lybiPriceSnapshot";
import { getReferralPayload } from "@/lib/referral";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";
import { reconcilePendingWithdrawsBestEffort } from "@/lib/withdrawState";

export const dynamic = "force-dynamic";

type IncludeKey = "me" | "composition" | "referral" | "price";
const ME_TIMEOUT_MS = 6_000;
const COMPOSITION_TIMEOUT_MS = 6_000;
const REFERRAL_TIMEOUT_MS = 2_500;
const PRICE_TIMEOUT_MS = 6_500;

function parseInclude(req: NextRequest): Set<IncludeKey> {
  const raw = req.nextUrl.searchParams.get("include") ?? "";
  const out = new Set<IncludeKey>();
  for (const part of raw.split(",")) {
    const v = part.trim();
    if (v === "me" || v === "composition" || v === "referral" || v === "price") out.add(v);
  }
  if (!out.size) out.add("me");
  return out;
}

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
    const auth = await requireAuth(req);
    if (!auth.ok) return auth.res;

    const include = parseInclude(req);
    const forceRefresh = req.nextUrl.searchParams.get("refresh") === "1";
    const uid = Number(auth.auth.uid);
    const ip = getClientIp(req);
    try {
      const limiter = await consumeRateLimitDistributed(`dashboard:${uid}:${ip}`, {
        max: 240,
        windowMs: 60 * 1000,
      });
      if (!limiter.allowed) {
        return NextResponse.json({ error: "too_many_requests" }, { status: 429 });
      }
    } catch {
      // Fail open when limiter persistence is degraded, to avoid dashboard-wide outages.
    }
    const origin = new URL(req.url).origin;
    const withdrawReconcilePromise = withTimeout(
      reconcilePendingWithdrawsBestEffort({
        limit: forceRefresh ? 8 : 4,
      }),
      1200,
    ).catch(() => undefined);

    const mePromise = include.has("me")
      ? withTimeout(
        buildUserMePayload(uid, { forceBalanceRefresh: forceRefresh }),
        ME_TIMEOUT_MS,
      ).catch(() => null)
      : Promise.resolve(null);
    const compositionPromise = include.has("composition")
      ? withTimeout(getCompositionSnapshotFromDbFirst(), COMPOSITION_TIMEOUT_MS).catch(() => null)
      : Promise.resolve(null);
    const referralPromise = include.has("referral")
      ? withTimeout(getReferralPayload(uid, origin), REFERRAL_TIMEOUT_MS).catch(() => null)
      : Promise.resolve(null);
    const pricePromise = include.has("price")
      ? withTimeout(getDashboardPriceSnapshot(), PRICE_TIMEOUT_MS).catch(() => null)
      : Promise.resolve(null);

    const [me, composition, referral, price] = await Promise.all([
      mePromise,
      compositionPromise,
      referralPromise,
      pricePromise,
    ]);
    await withdrawReconcilePromise;

    return NextResponse.json(
      { me, composition, referral, price },
      { headers: { "Cache-Control": "private, max-age=60, stale-while-revalidate=300" } },
    );
  } catch (err) {
    return NextResponse.json(
      { error: "INTERNAL_ERROR" },
      { status: 500 },
    );
  }
}
