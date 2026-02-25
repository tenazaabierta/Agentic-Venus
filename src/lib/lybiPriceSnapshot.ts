import { getPool } from "./db";
import { getDailyEstimatedLybiApr } from "./lybiApr";
import { getDailyCache, getLatestCache, setDailyCache } from "./dailyCache";
import { getLybiAdaPrimarySnapshot } from "./mayz";
import { getLatestCoherentLybiPricePair } from "./lybiHourlyRefresh";

type DashboardPricePayload = {
  navAda: number | null;
  navUsd: number | null;
  adaUsd: number | null;
  apr: number | null;
  source: "mayz_primary" | "mayz_cache";
};

declare global {
  // eslint-disable-next-line no-var
  var __cashbridge_ada_usd_cache:
    | {
        at: number;
        price: number | null;
      }
    | undefined;
}

const ADA_USD_TTL_MS = 5 * 60 * 1000;
const ADA_USD_CACHE_KEY = "ada-usd:dashboard";
const MAYZ_SNAPSHOT_CACHE_KEY = "mayz:lybi-ada:snapshot";
const ADA_USD_REQUEST_TIMEOUT_MS = 2000;
const ADA_USD_LIVE_FETCH_TIMEOUT_MS = 1500;
const MAYZ_FAST_TIMEOUT_MS = 2400;
const MAYZ_RETRY_TIMEOUT_MS = 2600;

function toNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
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

async function fetchAdaUsdFast(): Promise<number | null> {
  const coingeckoApiKey = process.env.COINGECKO_API_KEY?.trim();
  const requests: Array<{ url: string; headers?: Record<string, string> }> = [];

  if (coingeckoApiKey) {
    requests.push({
      url: "https://pro-api.coingecko.com/api/v3/simple/price?ids=cardano&vs_currencies=usd",
      headers: { "x-cg-pro-api-key": coingeckoApiKey, Accept: "application/json" },
    });
  }
  requests.push({
    url: "https://api.coingecko.com/api/v3/simple/price?ids=cardano&vs_currencies=usd",
    headers: { Accept: "application/json" },
  });
  requests.push({
    url: "https://api.binance.com/api/v3/ticker/price?symbol=ADAUSDT",
    headers: { Accept: "application/json" },
  });

  for (const req of requests) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ADA_USD_REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(req.url, {
        headers: req.headers,
        cache: "no-store",
        signal: ctrl.signal,
      });
      if (!res.ok) continue;
      const json = await res.json().catch(() => null) as any;
      const maybePrice = req.url.includes("binance")
        ? Number(json?.price)
        : Number(json?.cardano?.usd);
      if (Number.isFinite(maybePrice) && maybePrice > 0) return maybePrice;
    } catch {
      // try next source
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

async function getAdaUsdCached(): Promise<number | null> {
  const now = Date.now();
  const memo = globalThis.__cashbridge_ada_usd_cache;
  if (memo && now - memo.at < ADA_USD_TTL_MS) return memo.price;

  const today = await getDailyCache<number>(ADA_USD_CACHE_KEY).catch(() => null);
  if (today && Number.isFinite(today) && today > 0) {
    globalThis.__cashbridge_ada_usd_cache = { at: now, price: today };
    return today;
  }

  const latest = await getLatestCache<number>(ADA_USD_CACHE_KEY).catch(() => null);
  const latestValue = latest?.payload;
  if (latestValue && Number.isFinite(latestValue) && latestValue > 0) {
    globalThis.__cashbridge_ada_usd_cache = { at: now, price: latestValue };
    return latestValue;
  }

  const price = await withTimeout(fetchAdaUsdFast(), ADA_USD_LIVE_FETCH_TIMEOUT_MS).catch(() => null);
  const normalized = price && price > 0 ? price : null;
  if (normalized) {
    await setDailyCache<number>(ADA_USD_CACHE_KEY, normalized).catch(() => undefined);
  }

  globalThis.__cashbridge_ada_usd_cache = { at: now, price: normalized };
  return normalized;
}

export async function getDashboardPriceSnapshot(): Promise<DashboardPricePayload> {
  const pool = getPool();
  const [navRows, estimatedApr, adaUsd, mayzCached, lybiAdaSnapshotFast] = await Promise.all([
    pool.query(
      `SELECT nav_usd
       FROM fund_nav
       WHERE fund='LYBI'
       ORDER BY nav_date DESC
       LIMIT 2`,
    ),
    withTimeout(getDailyEstimatedLybiApr(), 1200).catch(() => null),
    getAdaUsdCached(),
    getLatestCache<{ navAda?: number }>(MAYZ_SNAPSHOT_CACHE_KEY).catch(() => null),
    withTimeout(getLybiAdaPrimarySnapshot({
      maxAttempts: 1,
      baseTimeoutMs: MAYZ_FAST_TIMEOUT_MS,
      timeoutStepMs: 0,
      retryBackoffMs: 0,
    }), MAYZ_FAST_TIMEOUT_MS + 200).catch(() => null),
  ]);

  const latest = navRows.rows[0];
  const previous = navRows.rows[1];
  let lybiAdaSnapshot = lybiAdaSnapshotFast;
  if (!lybiAdaSnapshot || !(lybiAdaSnapshot.navAda > 0)) {
    lybiAdaSnapshot = await withTimeout(getLybiAdaPrimarySnapshot({
      maxAttempts: 1,
      baseTimeoutMs: MAYZ_RETRY_TIMEOUT_MS,
      timeoutStepMs: 0,
      retryBackoffMs: 0,
    }), MAYZ_RETRY_TIMEOUT_MS + 300).catch(() => null);
  }
  const liveNavAda = lybiAdaSnapshot && lybiAdaSnapshot.navAda > 0
    ? lybiAdaSnapshot.navAda
    : null;
  if (liveNavAda && lybiAdaSnapshot) {
    await setDailyCache(MAYZ_SNAPSHOT_CACHE_KEY, {
      navAda: lybiAdaSnapshot.navAda,
      asOf: lybiAdaSnapshot.asOf ?? null,
      fetchedAt: lybiAdaSnapshot.fetchedAt ?? new Date().toISOString(),
    }).catch(() => undefined);
  }
  const coherentFallback = (!(liveNavAda && adaUsd && adaUsd > 0))
    ? await getLatestCoherentLybiPricePair().catch(() => null)
    : null;
  const usedCoherentFallback = Boolean(coherentFallback);
  const navAdaFromCache = Number(mayzCached?.payload?.navAda ?? NaN);
  const navAdaResolved = liveNavAda && liveNavAda > 0
    ? liveNavAda
    : coherentFallback?.navAda && coherentFallback.navAda > 0
      ? coherentFallback.navAda
    : Number.isFinite(navAdaFromCache) && navAdaFromCache > 0
      ? navAdaFromCache
      : null;
  const adaUsdResolved = (liveNavAda && adaUsd && adaUsd > 0)
    ? adaUsd
    : coherentFallback?.adaUsd && coherentFallback.adaUsd > 0
      ? coherentFallback.adaUsd
      : adaUsd;
  const navUsdFromMayz = navAdaResolved && adaUsdResolved && adaUsdResolved > 0 ? navAdaResolved * adaUsdResolved : null;
  const navUsdFromDb = latest ? toNum(latest.nav_usd) : 0;
  const navUsd = navUsdFromMayz && navUsdFromMayz > 0
    ? navUsdFromMayz
    : navUsdFromDb > 0
      ? navUsdFromDb
      : null;

  let apr: number | null = null;
  if (estimatedApr && Number.isFinite(estimatedApr.aprAnnual)) {
    apr = Math.max(0, estimatedApr.aprAnnual);
  } else if (latest && previous) {
    const today = toNum(latest.nav_usd);
    const yesterday = toNum(previous.nav_usd);
    if (today > 0 && yesterday > 0) apr = (today / yesterday - 1) * 365;
  }

  return {
    navAda: navAdaResolved && navAdaResolved > 0 ? navAdaResolved : null,
    navUsd: navUsd && navUsd > 0 ? navUsd : null,
    adaUsd: adaUsdResolved ?? null,
    apr,
    source: liveNavAda && !usedCoherentFallback ? "mayz_primary" : "mayz_cache",
  };
}
