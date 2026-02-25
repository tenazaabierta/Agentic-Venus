/**
 * GET /api/lybi-price
 *
 * LYBI/ADA source policy:
 *   1. Primary and only live source: MAYZ price API (priceADAx1e6).
 *
 * LYBI/USD is computed as: LYBI_ADA * ADA_USD.
 */

import { NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { fetchAdaUsdPrice, fetchMayzNavSnapshot } from "@/lib/mayz";
import { getDailyEstimatedLybiApr } from "@/lib/lybiApr";
import { getLatestCache, setDailyCache } from "@/lib/dailyCache";
import { getLatestCoherentLybiPricePair } from "@/lib/lybiHourlyRefresh";

const PRICE_CACHE_TTL_MS = 900_000;
const MAYZ_SNAPSHOT_CACHE_KEY = "mayz:lybi-ada:snapshot";

type LybiPricePayload = {
  navAda: number | null;
  navUsd: number | null;
  adaUsd: number | null;
  apr: number | null;
  source: "mayz";
};

const SAFE_FALLBACK_APR_ANNUAL = 0.0577;

declare global {
  // eslint-disable-next-line no-var
  var __cashbridge_lybi_price_cache:
    | {
        at: number;
        payload: LybiPricePayload;
      }
    | undefined;
}

const CDN_CACHE_HEADER = "public, s-maxage=900, stale-while-revalidate=86400";

function toNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export const dynamic = "force-dynamic";

export async function GET() {
  const now = Date.now();
  const memo = globalThis.__cashbridge_lybi_price_cache;
  try {
    if (memo && now - memo.at < PRICE_CACHE_TTL_MS) {
      const cachedRes = NextResponse.json(
        memo.payload,
        { headers: { "Cache-Control": CDN_CACHE_HEADER } },
      );
      return cachedRes;
    }

    let navAda: number | null = null;
    let adaUsd: number | null = null;
    let navUsd: number | null = null;
    let apr: number | null = memo?.payload?.apr ?? SAFE_FALLBACK_APR_ANNUAL;
    const source: "mayz" = "mayz";

    const [adaUsdLive, mayzSnapshot] = await Promise.all([
      fetchAdaUsdPrice().catch(() => null),
      fetchMayzNavSnapshot({
        maxAttempts: 4,
        baseTimeoutMs: 2500,
        timeoutStepMs: 500,
        retryBackoffMs: 200,
      }).catch(() => null),
    ]);

    const liveAdaUsd = adaUsdLive && adaUsdLive > 0 ? adaUsdLive : null;
    const liveNavAda = mayzSnapshot && mayzSnapshot.navAda > 0 ? mayzSnapshot.navAda : null;
    const memoHasPair = Boolean(
      memo?.payload?.navAda && memo.payload.navAda > 0
      && memo?.payload?.adaUsd && memo.payload.adaUsd > 0
      && memo?.payload?.navUsd && memo.payload.navUsd > 0,
    );
    const coherentFallback = (!(liveAdaUsd && liveNavAda))
      ? await getLatestCoherentLybiPricePair().catch(() => null)
      : null;

    if (liveAdaUsd && liveNavAda) {
      adaUsd = liveAdaUsd;
      navAda = liveNavAda;
      navUsd = liveNavAda * liveAdaUsd;
    } else if (coherentFallback) {
      adaUsd = coherentFallback.adaUsd;
      navAda = coherentFallback.navAda;
      navUsd = coherentFallback.navUsd;
    } else if (memoHasPair) {
      adaUsd = memo?.payload?.adaUsd ?? null;
      navAda = memo?.payload?.navAda ?? null;
      navUsd = memo?.payload?.navUsd ?? null;
    } else {
      adaUsd = liveAdaUsd ?? (memo?.payload?.adaUsd ?? null);
      navAda = liveNavAda ?? (memo?.payload?.navAda ?? null);
      navUsd = (navAda && navAda > 0 && adaUsd && adaUsd > 0) ? navAda * adaUsd : (memo?.payload?.navUsd ?? null);
    }

    try {
      await ensureSchema();
      const pool = getPool();

      if (liveAdaUsd) {
        await setDailyCache<number>("ada-usd:dashboard", liveAdaUsd).catch(() => undefined);
      }

      if (liveNavAda) {
        await setDailyCache(MAYZ_SNAPSHOT_CACHE_KEY, {
          navAda: liveNavAda,
          asOf: mayzSnapshot?.asOf ?? null,
          fetchedAt: mayzSnapshot?.fetchedAt ?? new Date().toISOString(),
        }).catch(() => undefined);
      } else if (!(navAda && navAda > 0)) {
        const latest = await getLatestCache<{ navAda?: number; asOf?: string | null; fetchedAt?: string }>(MAYZ_SNAPSHOT_CACHE_KEY).catch(() => null);
        const cachedNavAda = Number(latest?.payload?.navAda ?? NaN);
        if (Number.isFinite(cachedNavAda) && cachedNavAda > 0) {
          navAda = cachedNavAda;
        }
      }

      if (navAda && navAda > 0 && adaUsd && adaUsd > 0) {
        navUsd = navAda * adaUsd;
      }

      // Persist daily USD NAV when computable.
      if (navUsd && navUsd > 0) {
        await pool.query(
          `INSERT INTO fund_nav (fund, nav_usd, nav_date)
           VALUES ('LYBI', $1, CURRENT_DATE)
           ON CONFLICT (fund, nav_date) DO UPDATE SET nav_usd = EXCLUDED.nav_usd`,
          [navUsd],
        ).catch(() => undefined);
      }

      // APR:
      // Primary = Liqwid supply APY weighted by LYBI composition, net of LYBI annual fee (daily cached).
      // Fallback = NAV day-over-day annualization.
      const estimatedApr = await getDailyEstimatedLybiApr().catch(() => null);
      if (estimatedApr && Number.isFinite(estimatedApr.aprAnnual)) {
        apr = Math.max(0, estimatedApr.aprAnnual);
      } else {
        const todayRow = (await pool.query(
          `SELECT nav_usd FROM fund_nav WHERE fund='LYBI' ORDER BY nav_date DESC LIMIT 1`,
        )).rows[0];

        const yesterdayRow = (await pool.query(
          `SELECT nav_usd FROM fund_nav
           WHERE fund='LYBI' AND nav_date < CURRENT_DATE
           ORDER BY nav_date DESC LIMIT 1`,
        )).rows[0];

        if (todayRow && yesterdayRow) {
          const today = toNum(todayRow.nav_usd);
          const yesterday = toNum(yesterdayRow.nav_usd);
          if (yesterday > 0 && today > 0) {
            apr = (today / yesterday - 1) * 365;
          }
        }
      }
    } catch {
      // DB/cache/APR path unavailable — keep live network values + safe APR fallback.
    }

    const payload: LybiPricePayload = {
      navAda,
      navUsd,
      adaUsd,
      apr: typeof apr === "number" && Number.isFinite(apr) ? Math.max(0, apr) : SAFE_FALLBACK_APR_ANNUAL,
      source,
    };
    globalThis.__cashbridge_lybi_price_cache = { at: now, payload };

    return NextResponse.json(payload, {
      headers: { "Cache-Control": CDN_CACHE_HEADER },
    });
  } catch {
    const payload: LybiPricePayload = {
      navAda: memo?.payload?.navAda ?? null,
      navUsd: memo?.payload?.navUsd ?? null,
      adaUsd: memo?.payload?.adaUsd ?? null,
      apr: memo?.payload?.apr ?? SAFE_FALLBACK_APR_ANNUAL,
      source: "mayz",
    };
    globalThis.__cashbridge_lybi_price_cache = { at: now, payload };
    return NextResponse.json(payload, {
      headers: { "Cache-Control": CDN_CACHE_HEADER },
    });
  }
}
