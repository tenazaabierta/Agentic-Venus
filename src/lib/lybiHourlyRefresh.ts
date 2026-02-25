import { ensureSchema, getPool } from "./db";
import { fetchAdaUsdPrice, fetchMayzNavSnapshot } from "./mayz";
import { getDailyCache, getLatestCache, setDailyCache } from "./dailyCache";

const MAYZ_SNAPSHOT_CACHE_KEY = "mayz:lybi-ada:snapshot";
const ADA_USD_CACHE_KEY = "ada-usd:dashboard";
export const LYBI_REFRESH_STATUS_CACHE_KEY = "lybi:hourly-refresh:last";

export type LybiPriceRefreshResult = {
  ok: boolean;
  navAda: number | null;
  adaUsd: number | null;
  navUsd: number | null;
  liveSourceUsed: boolean;
  fallbackUsed: boolean;
  refreshedAt: string;
  message: string;
};

type LybiRefreshStatusPayload = {
  ok: boolean;
  liveSourceUsed: boolean;
  fallbackUsed: boolean;
  navAda: number | null;
  adaUsd: number | null;
  navUsd: number | null;
  message: string;
  refreshedAt: string;
};

export type CoherentLybiPricePair = {
  navAda: number;
  adaUsd: number;
  navUsd: number;
  refreshedAt: string | null;
  source: "hourly_refresh_cache";
};

function todayIsoUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function getLatestCoherentLybiPricePair(): Promise<CoherentLybiPricePair | null> {
  const latest = await getLatestCache<LybiRefreshStatusPayload>(LYBI_REFRESH_STATUS_CACHE_KEY).catch(() => null);
  const payload = latest?.payload;
  const navAda = Number(payload?.navAda ?? NaN);
  const adaUsd = Number(payload?.adaUsd ?? NaN);
  const navUsd = Number(payload?.navUsd ?? NaN);
  if (!(Number.isFinite(navAda) && navAda > 0)) return null;
  if (!(Number.isFinite(adaUsd) && adaUsd > 0)) return null;
  if (!(Number.isFinite(navUsd) && navUsd > 0)) return null;
  return {
    navAda,
    adaUsd,
    navUsd,
    refreshedAt: payload?.refreshedAt ?? latest?.date ?? null,
    source: "hourly_refresh_cache",
  };
}

export async function refreshLybiPriceNow(): Promise<LybiPriceRefreshResult> {
  await ensureSchema();
  const pool = getPool();
  const [adaUsd, mayzSnapshot] = await Promise.all([
    fetchAdaUsdPrice().catch(() => null),
    fetchMayzNavSnapshot({
      maxAttempts: 4,
      baseTimeoutMs: 3500,
      timeoutStepMs: 1000,
      retryBackoffMs: 250,
    }).catch(() => null),
  ]);

  let liveSourceUsed = false;
  let fallbackUsed = false;
  const refreshedAt = new Date().toISOString();

  const liveNavAda = mayzSnapshot && mayzSnapshot.navAda > 0 ? mayzSnapshot.navAda : null;
  const liveAdaUsd = adaUsd && Number.isFinite(adaUsd) && adaUsd > 0 ? adaUsd : null;
  if (liveNavAda) {
    liveSourceUsed = true;
  }
  let navAda = liveNavAda;
  let adaUsdValue = liveAdaUsd;

  // Keep LYBI/ADA and ADA/USD coherent: if one live source fails, prefer the latest
  // persisted pair before mixing fresh+stale values.
  if (!(liveNavAda && liveAdaUsd)) {
    const coherent = await getLatestCoherentLybiPricePair().catch(() => null);
    if (coherent) {
      navAda = coherent.navAda;
      adaUsdValue = coherent.adaUsd;
      fallbackUsed = true;
    }
  }

  if (!navAda) {
    const cachedMayz = await getLatestCache<{ navAda?: number }>(MAYZ_SNAPSHOT_CACHE_KEY).catch(() => null);
    const cachedNavAda = Number(cachedMayz?.payload?.navAda ?? NaN);
    if (Number.isFinite(cachedNavAda) && cachedNavAda > 0) {
      navAda = cachedNavAda;
      fallbackUsed = true;
    }
  }

  if (!adaUsdValue) {
    const cachedAdaToday = await getDailyCache<number>(ADA_USD_CACHE_KEY).catch(() => null);
    if (cachedAdaToday && Number.isFinite(cachedAdaToday) && cachedAdaToday > 0) {
      adaUsdValue = cachedAdaToday;
      fallbackUsed = true;
    } else {
      const cachedAdaLatest = await getLatestCache<number>(ADA_USD_CACHE_KEY).catch(() => null);
      const latest = cachedAdaLatest?.payload;
      if (latest && Number.isFinite(latest) && latest > 0) {
        adaUsdValue = latest;
        fallbackUsed = true;
      }
    }
  }

  if (adaUsdValue) {
    await setDailyCache<number>(ADA_USD_CACHE_KEY, adaUsdValue).catch(() => undefined);
  }

  if (navAda) {
    await setDailyCache(MAYZ_SNAPSHOT_CACHE_KEY, {
      navAda,
      asOf: mayzSnapshot?.asOf ?? null,
      fetchedAt: mayzSnapshot?.fetchedAt ?? new Date().toISOString(),
    }).catch(() => undefined);
  }

  const navUsd = navAda && adaUsdValue ? navAda * adaUsdValue : null;
  if (navUsd && navUsd > 0) {
    await pool.query(
      `INSERT INTO fund_nav (fund, nav_usd, nav_date)
       VALUES ('LYBI', $1, $2)
       ON CONFLICT (fund, nav_date) DO UPDATE SET nav_usd = EXCLUDED.nav_usd`,
      [navUsd, todayIsoUtc()],
    );
  }

  if (!navAda) {
    const failed: LybiPriceRefreshResult = {
      ok: false,
      navAda: null,
      adaUsd: adaUsdValue,
      navUsd,
      liveSourceUsed,
      fallbackUsed,
      refreshedAt,
      message: "could_not_fetch_live_lybi_ada_from_mayz",
    };
    const statusPayload: LybiRefreshStatusPayload = { ...failed };
    await setDailyCache<LybiRefreshStatusPayload>(LYBI_REFRESH_STATUS_CACHE_KEY, statusPayload).catch(() => undefined);
    return failed;
  }

  const usedFallbackOnly = !liveSourceUsed && fallbackUsed;

  if (!adaUsdValue) {
    const partial: LybiPriceRefreshResult = {
      ok: true,
      navAda,
      adaUsd: null,
      navUsd: null,
      liveSourceUsed,
      fallbackUsed: usedFallbackOnly || fallbackUsed,
      refreshedAt,
      message: usedFallbackOnly
        ? "mayz_live_unavailable_using_cached_lybi_ada_and_missing_ada_usd"
        : "lybi_ada_updated_but_ada_usd_unavailable",
    };
    const statusPayload: LybiRefreshStatusPayload = { ...partial };
    await setDailyCache<LybiRefreshStatusPayload>(LYBI_REFRESH_STATUS_CACHE_KEY, statusPayload).catch(() => undefined);
    return partial;
  }

  const success: LybiPriceRefreshResult = {
    ok: true,
    navAda,
    adaUsd: adaUsdValue,
    navUsd,
    liveSourceUsed,
    fallbackUsed: usedFallbackOnly || fallbackUsed,
    refreshedAt,
    message: usedFallbackOnly ? "lybi_price_refreshed_from_cache_fallback" : "lybi_price_refreshed",
  };
  const statusPayload: LybiRefreshStatusPayload = { ...success };
  await setDailyCache<LybiRefreshStatusPayload>(LYBI_REFRESH_STATUS_CACHE_KEY, statusPayload).catch(() => undefined);
  return success;
}
