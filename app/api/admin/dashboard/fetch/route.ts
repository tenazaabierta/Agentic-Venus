import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAdminAction } from "@/lib/routeAuth";
import { getDailyCache, setDailyCache } from "@/lib/dailyCache";
import { getDailyEstimatedLybiApr } from "@/lib/lybiApr";
import {
  fetchAdaUsdPrice,
  fetchMayzNavSnapshot,
} from "@/lib/mayz";

export const dynamic = "force-dynamic";

type RefreshKey = "ada_usd" | "lybi_price" | "nav" | "composition" | "apy";

const VALID_KEYS: ReadonlySet<RefreshKey> = new Set([
  "ada_usd",
  "lybi_price",
  "nav",
  "composition",
  "apy",
]);
const MAYZ_SNAPSHOT_CACHE_KEY = "mayz:lybi-ada:snapshot";

function todayIsoUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function asRefreshKey(value: string): RefreshKey | null {
  return VALID_KEYS.has(value as RefreshKey) ? (value as RefreshKey) : null;
}

function truncate(input: string, max = 180): string {
  return input.length <= max ? input : input.slice(0, max);
}

function adminRedirect(req: NextRequest, params: {
  status: "ok" | "error";
  key: string;
  message: string;
}) {
  const url = new URL("/admin", req.url);
  url.searchParams.set("fetchStatus", params.status);
  url.searchParams.set("fetchKey", params.key);
  url.searchParams.set("fetchMessage", truncate(params.message));
  return NextResponse.redirect(url, { status: 303 });
}

async function clearTodayCacheKeys(keys: string[]): Promise<void> {
  if (keys.length <= 0) return;
  const pool = getPool();
  await pool.query(
    `DELETE FROM daily_cache
     WHERE cache_date = $1
       AND cache_key = ANY($2::text[])`,
    [todayIsoUtc(), keys],
  );
}

async function refreshAdaUsdNow(): Promise<string> {
  const adaUsd = await fetchAdaUsdPrice().catch(() => null);
  if (!adaUsd || !Number.isFinite(adaUsd) || adaUsd <= 0) {
    throw new Error("could_not_fetch_ada_usd");
  }
  await setDailyCache<number>("ada-usd:dashboard", adaUsd);
  return `ADA/USD updated to $${adaUsd.toFixed(4)}`;
}

async function getAdaUsdBestEffort(): Promise<number | null> {
  const live = await fetchAdaUsdPrice().catch(() => null);
  if (live && Number.isFinite(live) && live > 0) {
    await setDailyCache<number>("ada-usd:dashboard", live).catch(() => undefined);
    return live;
  }

  const today = await getDailyCache<number>("ada-usd:dashboard").catch(() => null);
  if (today && Number.isFinite(today) && today > 0) return today;
  return null;
}

type LybiAdaPrimaryCachePayload = {
  navAda: number;
  asOf: string | null;
  fetchedAt: string;
};

async function refreshLybiNavNow(overrideNavAdaInput?: number): Promise<string> {
  const overrideNavAda = Number(overrideNavAdaInput);

  if (Number.isFinite(overrideNavAda) && overrideNavAda > 0) {
    const adaUsd = await getAdaUsdBestEffort();
    await setDailyCache<LybiAdaPrimaryCachePayload>(MAYZ_SNAPSHOT_CACHE_KEY, {
      navAda: overrideNavAda,
      asOf: null,
      fetchedAt: new Date().toISOString(),
    }).catch(() => undefined);
    if (!adaUsd || adaUsd <= 0) {
      return `LYBI ADA updated to ${overrideNavAda.toFixed(6)} from MAYZ, but ADA/USD unavailable`;
    }
    const navUsd = overrideNavAda * adaUsd;
    if (!navUsd || !Number.isFinite(navUsd) || navUsd <= 0) {
      throw new Error("could_not_compute_lybi_nav_usd");
    }
    const pool = getPool();
    await pool.query(
      `INSERT INTO fund_nav (fund, nav_usd, nav_date)
       VALUES ('LYBI', $1, $2)
       ON CONFLICT (fund, nav_date)
       DO UPDATE SET nav_usd = EXCLUDED.nav_usd`,
      [navUsd, todayIsoUtc()],
    );
    return `LYBI ADA ${overrideNavAda.toFixed(6)} (MAYZ) -> NAV $${navUsd.toFixed(4)}`;
  }

  // Admin "FETCH" for LYBI price must use MAYZ live only and never report a cache fallback.
  const mayz = await fetchMayzNavSnapshot({
    maxAttempts: 8,
    baseTimeoutMs: 3000,
    timeoutStepMs: 750,
    retryBackoffMs: 250,
  }).catch(() => null);
  const navAda = mayz?.navAda && mayz.navAda > 0 ? mayz.navAda : null;
  if (!navAda) {
    throw new Error("could_not_fetch_live_lybi_ada_from_mayz");
  }

  await setDailyCache<LybiAdaPrimaryCachePayload>(MAYZ_SNAPSHOT_CACHE_KEY, {
    navAda,
    asOf: mayz?.asOf ?? null,
    fetchedAt: mayz?.fetchedAt ?? new Date().toISOString(),
  }).catch(() => undefined);

  const adaUsd = await getAdaUsdBestEffort();
  if (!adaUsd || adaUsd <= 0) {
    return `LYBI ADA ${navAda.toFixed(6)} (MAYZ live) updated, but ADA/USD unavailable`;
  }

  const navUsd = navAda * adaUsd;
  if (!navUsd || !Number.isFinite(navUsd) || navUsd <= 0) {
    throw new Error("could_not_compute_lybi_nav_usd");
  }

  const pool = getPool();
  await pool.query(
    `INSERT INTO fund_nav (fund, nav_usd, nav_date)
     VALUES ('LYBI', $1, $2)
     ON CONFLICT (fund, nav_date)
     DO UPDATE SET nav_usd = EXCLUDED.nav_usd`,
    [navUsd, todayIsoUtc()],
  );

  return `LYBI ADA ${navAda.toFixed(6)} (MAYZ live) -> NAV $${navUsd.toFixed(4)}`;
}

async function refreshCompositionNow(req: NextRequest): Promise<string> {
  await clearTodayCacheKeys([
    "blockfrost:lybi-composition:trusted",
    "blockfrost:lybi-composition:attempt",
  ]);

  const origin = new URL(req.url).origin;
  const res = await fetch(`${origin}/api/lybi-composition`, {
    method: "GET",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      Cookie: req.headers.get("cookie") ?? "",
    },
  });
  if (!res.ok) {
    throw new Error(`composition_http_${res.status}`);
  }

  const payload = await res.json().catch(() => null) as {
    status?: string;
    reasonCode?: string | null;
    asOf?: string;
  } | null;
  if (!payload) {
    throw new Error("composition_invalid_payload");
  }

  const status = String(payload.status ?? "unknown");
  if (status === "trusted") {
    return `LYBI composition refreshed (${String(payload.asOf ?? "now")})`;
  }
  return `LYBI composition fallback (${status}${payload.reasonCode ? `: ${payload.reasonCode}` : ""})`;
}

async function refreshApyNow(): Promise<string> {
  await clearTodayCacheKeys([
    "lybi:estimated-apr:liqwid",
    "lybi:estimated-apr:liqwid:attempt",
  ]);

  const apy = await getDailyEstimatedLybiApr().catch(() => null);
  if (!apy || !Number.isFinite(apy.aprAnnual)) {
    throw new Error("could_not_refresh_apy");
  }
  return `Weighted APY updated to ${(apy.aprAnnual * 100).toFixed(2)}%`;
}

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAdminAction(req);
  if (!auth.ok) return auth.res;

  const body = await readBody(req);
  const rawKey = String(body.key ?? "").trim();
  const navAdaOverride = Number(String(body.navAdaOverride ?? "").trim());
  const key = asRefreshKey(rawKey);
  if (!key) {
    return adminRedirect(req, {
      status: "error",
      key: rawKey || "unknown",
      message: "invalid_refresh_key",
    });
  }

  try {
    let message = "";
    if (key === "ada_usd") {
      message = await refreshAdaUsdNow();
    } else if (key === "lybi_price" || key === "nav") {
      message = await refreshLybiNavNow(
        Number.isFinite(navAdaOverride) && navAdaOverride > 0 ? navAdaOverride : undefined,
      );
    } else if (key === "composition") {
      message = await refreshCompositionNow(req);
    } else if (key === "apy") {
      message = await refreshApyNow();
    }

    return adminRedirect(req, { status: "ok", key, message });
  } catch (err) {
    return adminRedirect(req, {
      status: "error",
      key,
      message: err instanceof Error ? err.message : "refresh_failed",
    });
  }
}
