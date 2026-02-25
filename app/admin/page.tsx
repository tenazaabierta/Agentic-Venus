import { ensureSchema, getPool } from "@/lib/db";
import { getAddressBalanceSnapshot } from "@/lib/blockfrost";
import { MAYZ_DAPP_PAGE, fetchAdaUsdPrice, getLybiAdaPrimarySnapshot } from "@/lib/mayz";
import {
  LYBI_REFRESH_STATUS_CACHE_KEY,
  getLatestCoherentLybiPricePair,
  refreshLybiPriceNow,
} from "@/lib/lybiHourlyRefresh";
import { getAuthCookie, verifyToken } from "@/lib/auth";
import { getReferralTreesForOwners, type ReferralNode } from "@/lib/referral";
import { getActivitySyncCronStatus } from "@/lib/activitySyncCron";
import { buildUserMePayload } from "@/lib/userDashboard";
import { redirect } from "next/navigation";
import { AdminFetchForm } from "./AdminFetchForm";

export const dynamic = "force-dynamic";

type RefreshKey = "ada_usd" | "lybi_price" | "nav" | "composition" | "apy";

type ProvenanceRow = {
  datum: string;
  value: string;
  source: string;
  updatedAt: string;
  fetchKey: RefreshKey;
};

type CacheMeta = {
  cacheDate: string | null;
  updatedAt: string | null;
  payload: any;
};

type LybiRefreshStatusPayload = {
  ok?: boolean;
  liveSourceUsed?: boolean;
  fallbackUsed?: boolean;
  navAda?: number | null;
  adaUsd?: number | null;
  navUsd?: number | null;
  message?: string;
  refreshedAt?: string;
};

type UserFilter =
  | "all"
  | "no_passkey"
  | "no_wallet"
  | "passkey_stale"
  | "never_passkey"
  | "admins"
  | "users";

type PasskeyDetail = {
  id: number;
  createdAt: string | null;
  lastUsedAt: string | null;
  counter: number;
  deviceType: string | null;
  backedUp: boolean | null;
  transports: string[];
  credentialShort: string;
};

type AuthEventSummary = {
  authMethod: string;
  succeeded: boolean;
  failureReason: string | null;
  createdAt: string;
};

type AdminUser = {
  id: number;
  phone: string;
  name: string | null;
  username: string | null;
  adminNote: string | null;
  role: string;
  isAmbassador: boolean;
  address: string | null;
  walletLybiBalance: number | null;
  walletAdaBalance: number | null;
  walletTotalUsd: number | null;
  walletBalanceUpdatedAt: string | null;
  walletBalanceSource: "live" | "snapshot" | "none";
  passkeyCount: number;
  passkeyLastUsedAt: string | null;
  passkeyCoverage: "platform" | "cross-platform" | "platform+cross" | "unknown" | "none";
  risk: "LOW" | "MED" | "HIGH";
  lastAuthMethod: string | null;
  lastAuthAt: string | null;
  lastAuthSucceeded: boolean | null;
  passkeys: PasskeyDetail[];
  recentAuthEvents: AuthEventSummary[];
  referralTree: ReferralNode[];
};

type AdminBalanceRefreshRow = {
  id: number;
  walletAddress: string | null;
  bonusUsd: number;
  prevLybiBalance: number | null;
};

type AdminLiveWalletBalance = {
  lybiBalance: number;
  adaBalance: number;
  totalUsd: number | null;
  updatedAt: string;
};

const SOURCE_LEGEND = [
  { source: "MAYZ Price API", detail: "https://dapp.mayz.io/api/prices/get-priceADAx1e6 (live)" },
  { source: "Vercel Cron", detail: "Hourly refresh via /api/cron/hourly-lybi-price" },
  { source: "Liqwid v2 + Blockfrost", detail: "LYBI composition + APY estimator cache" },
  { source: "fund_nav", detail: "Latest LYBI NAV in USD persisted in fund_nav table" },
  { source: "Live FX APIs", detail: "ADA/USD from CoinGecko/Binance/Kraken chain" },
] as const;

const MAYZ_SNAPSHOT_CACHE_KEY = "mayz:lybi-ada:snapshot";
const ADMIN_USERS_LIMIT = 120;
const LYBI_DECIMALS = 6;
const ADMIN_BALANCE_REFRESH_CONCURRENCY = 4;
const ADMIN_BALANCE_REFRESH_TOTAL_TIMEOUT_MS = 4_500;
const MIN_LYBI_DELTA = 1e-9;

type ActivitySyncCronStatusView = {
  ok: boolean;
  processed: number;
  success: number;
  failed: number;
  wrapped: boolean;
  batchSize: number;
  startedAt: string;
  finishedAt: string;
  nextCursor: number;
  failedUsers: Array<{ userId: number; error: string }>;
} | null;

type LybiParticipationRow = {
  userId: number;
  label: string;
  lybi: number;
  percent: number;
  usd: number | null;
};

function formatPriceSource(source: "mayz" | "mayz_cache" | null): string {
  if (source === "mayz") return "MAYZ Price API";
  if (source === "mayz_cache") return "MAYZ Price API (DB cache)";
  return "Unknown";
}

function formatUtc(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return `${d.toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

function formatNavDateUtc(value: unknown): string {
  if (!value) return "—";
  const day = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  return `${day} 00:00:00 UTC`;
}

function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return "$0.00";
  return `$${value.toFixed(2)}`;
}

function formatLybi(value: number): string {
  if (!Number.isFinite(value)) return "0.000000";
  return value.toFixed(6);
}

function formatAda(value: number): string {
  if (!Number.isFinite(value)) return "A0.000000";
  return `A${value.toFixed(6)}`;
}

function referralName(node: { id: number; name: string | null; username: string | null; alias?: string | null }): string {
  const alias = String(node.alias ?? "").trim();
  if (alias) return alias;
  const name = String(node.name ?? "").trim();
  if (name) return name;
  const username = String(node.username ?? "").trim();
  if (username) return username;
  return `User #${node.id}`;
}

function shortCredentialId(id: string): string {
  if (!id) return "—";
  if (id.length <= 14) return id;
  return `${id.slice(0, 8)}...${id.slice(-4)}`;
}

function computeCoverage(input: {
  passkeyCount: number;
  hasPlatform: boolean;
  hasCrossPlatform: boolean;
}): AdminUser["passkeyCoverage"] {
  if (input.passkeyCount <= 0) return "none";
  if (input.hasPlatform && input.hasCrossPlatform) return "platform+cross";
  if (input.hasPlatform) return "platform";
  if (input.hasCrossPlatform) return "cross-platform";
  return "unknown";
}

function computeRisk(passkeyCount: number, passkeyLastUsedAt: string | null): AdminUser["risk"] {
  if (passkeyCount <= 0) return "HIGH";
  if (!passkeyLastUsedAt) return "MED";
  const lastUsedMs = new Date(passkeyLastUsedAt).getTime();
  if (!Number.isFinite(lastUsedMs)) return "MED";
  const ageDays = (Date.now() - lastUsedMs) / (24 * 60 * 60 * 1000);
  if (ageDays > 30) return "MED";
  return "LOW";
}

function applyUserFilter(users: AdminUser[], filter: UserFilter): AdminUser[] {
  const now = Date.now();
  return users.filter((u) => {
    if (filter === "all") return true;
    if (filter === "no_passkey") return u.passkeyCount <= 0;
    if (filter === "no_wallet") return !u.address;
    if (filter === "never_passkey") return u.passkeyCount > 0 && !u.passkeyLastUsedAt;
    if (filter === "admins") return u.role === "ADMIN";
    if (filter === "users") return u.role !== "ADMIN";
    if (filter === "passkey_stale") {
      if (!u.passkeyLastUsedAt) return false;
      const ms = new Date(u.passkeyLastUsedAt).getTime();
      if (!Number.isFinite(ms)) return false;
      return (now - ms) / (24 * 60 * 60 * 1000) > 30;
    }
    return true;
  });
}

async function mapWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;
  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      await worker(items[index], index);
    }
  });
  await Promise.all(runners);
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

async function refreshWalletBalancesForAdminLogin(): Promise<Map<number, AdminLiveWalletBalance>> {
  const pool = getPool();
  const rows = (await pool.query(
    `SELECT
       u.id,
       COALESCE(u.bonus_usd, 0) AS bonus_usd,
       ls.lybi_balance AS snapshot_lybi_balance,
       (
         SELECT w.address
         FROM wallets w
         WHERE w.user_id = u.id
         ORDER BY w.id DESC
         LIMIT 1
       ) AS wallet_address
     FROM users u
     LEFT JOIN LATERAL (
       SELECT lybi_balance
       FROM user_balance_snapshots s
       WHERE s.user_id = u.id
       ORDER BY s.snapshot_date DESC
       LIMIT 1
     ) ls ON true
     ORDER BY u.id DESC
     LIMIT $1`,
    [ADMIN_USERS_LIMIT],
  )).rows as Array<{ id: unknown; bonus_usd: unknown; wallet_address: unknown; snapshot_lybi_balance: unknown }>;

  const latestNavRow = (await pool.query(
    `SELECT nav_usd
     FROM fund_nav
     WHERE fund='LYBI'
     ORDER BY nav_date DESC
     LIMIT 1`,
  )).rows[0];
  const navUsd = Number(latestNavRow?.nav_usd ?? NaN);
  const hasNavUsd = Number.isFinite(navUsd) && navUsd > 0;

  const targets: AdminBalanceRefreshRow[] = rows.map((r) => ({
    id: Number(r.id),
    walletAddress: r.wallet_address ? String(r.wallet_address) : null,
    bonusUsd: Number.isFinite(Number(r.bonus_usd)) ? Number(r.bonus_usd) : 0,
    prevLybiBalance: Number.isFinite(Number(r.snapshot_lybi_balance)) ? Math.max(Number(r.snapshot_lybi_balance), 0) : null,
  })).filter((r) => Number.isFinite(r.id) && r.id > 0 && String(r.walletAddress ?? "").trim().length > 0);

  const out = new Map<number, AdminLiveWalletBalance>();
  const snapshotDate = new Date().toISOString().slice(0, 10);

  await mapWithConcurrency(targets, ADMIN_BALANCE_REFRESH_CONCURRENCY, async (target) => {
    const address = String(target.walletAddress ?? "").trim();
    if (!address) return;
    try {
      const bal = await getAddressBalanceSnapshot(address, { forceRefresh: true });
      const lybiBalance = Number(bal.lybiRaw) / Math.pow(10, LYBI_DECIMALS);
      const adaBalance = Number(bal.adaLovelace) / 1_000_000;
      const depositedUsd = hasNavUsd ? Math.max(lybiBalance, 0) * navUsd : null;
      const totalUsd = depositedUsd === null ? null : depositedUsd + Math.max(target.bonusUsd, 0);
      const updatedAt = new Date().toISOString();

      out.set(target.id, {
        lybiBalance: Number.isFinite(lybiBalance) ? Math.max(lybiBalance, 0) : 0,
        adaBalance: Number.isFinite(adaBalance) ? Math.max(adaBalance, 0) : 0,
        totalUsd: totalUsd !== null && Number.isFinite(totalUsd) ? Math.max(totalUsd, 0) : null,
        updatedAt,
      });

      await pool.query(
        `INSERT INTO user_balance_snapshots
           (user_id, snapshot_date, lybi_balance, total_usd, nav_usd, updated_at)
         VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (user_id, snapshot_date)
         DO UPDATE SET
           lybi_balance = EXCLUDED.lybi_balance,
           total_usd = EXCLUDED.total_usd,
           nav_usd = EXCLUDED.nav_usd,
           updated_at = now()`,
        [
          target.id,
          snapshotDate,
          Number.isFinite(lybiBalance) ? Math.max(lybiBalance, 0) : 0,
          totalUsd !== null && Number.isFinite(totalUsd) ? Math.max(totalUsd, 0) : Math.max(target.bonusUsd, 0),
          hasNavUsd ? navUsd : null,
        ],
      ).catch(() => undefined);

      // If admin-triggered refresh detects a LYBI balance change, force an activity sync
      // so deposits/withdrawals and notifications are not skipped by the snapshot update.
      const prevLybi = target.prevLybiBalance;
      const changed =
        prevLybi === null
          ? lybiBalance >= MIN_LYBI_DELTA
          : Math.abs(lybiBalance - prevLybi) >= MIN_LYBI_DELTA;
      if (changed) {
        void withTimeout(
          buildUserMePayload(target.id, {
            forceBalanceRefresh: true,
            waitForActivitySync: true,
          }),
          1500,
        ).catch(() => undefined);
      }
    } catch {
      // Keep admin page rendering; fall back to snapshots for table display.
    }
  });

  return out;
}

async function getData(filter: UserFilter) {
  await ensureSchema();
  const pool = getPool();
  const nowIso = new Date().toISOString();
  const liveBalancesByUser = await withTimeout(
    refreshWalletBalancesForAdminLogin(),
    ADMIN_BALANCE_REFRESH_TOTAL_TIMEOUT_MS,
  ).catch(() => new Map<number, AdminLiveWalletBalance>());

  const rawUsers = (await pool.query(`
    WITH passkey_stats AS (
      SELECT
        p.user_id,
        COUNT(*)::int AS passkey_count,
        MAX(p.last_used_at) AS passkey_last_used_at,
        BOOL_OR('internal' = ANY(COALESCE(p.transports, '{}'))) AS has_platform,
        BOOL_OR(
          EXISTS (
            SELECT 1
            FROM unnest(COALESCE(p.transports, '{}')) AS t
            WHERE t <> 'internal'
          )
        ) AS has_cross_platform
      FROM user_passkeys p
      GROUP BY p.user_id
    )
    SELECT
      u.id,
      u.phone,
      u.name,
      u.username,
      NULLIF(to_jsonb(u)->>'admin_note', '') AS admin_note,
      u.role,
      u.is_ambassador,
      COALESCE(u.bonus_usd, 0) AS bonus_usd,
      (SELECT address FROM wallets w WHERE w.user_id=u.id ORDER BY w.id DESC LIMIT 1) AS address,
      ls.lybi_balance AS snapshot_lybi_balance,
      ls.total_usd AS snapshot_total_usd,
      ls.updated_at AS snapshot_updated_at,
      COALESCE(ps.passkey_count, 0) AS passkey_count,
      ps.passkey_last_used_at,
      COALESCE(ps.has_platform, false) AS has_platform,
      COALESCE(ps.has_cross_platform, false) AS has_cross_platform,
      le.auth_method AS last_auth_method,
      le.succeeded AS last_auth_succeeded,
      le.created_at AS last_auth_at
    FROM users u
    LEFT JOIN LATERAL (
      SELECT lybi_balance, total_usd, updated_at
      FROM user_balance_snapshots s
      WHERE s.user_id = u.id
      ORDER BY s.snapshot_date DESC
      LIMIT 1
    ) ls ON true
    LEFT JOIN passkey_stats ps ON ps.user_id = u.id
    LEFT JOIN LATERAL (
      SELECT ae.auth_method, ae.succeeded, ae.created_at
      FROM auth_events ae
      WHERE ae.user_id = u.id
      ORDER BY ae.created_at DESC
      LIMIT 1
    ) le ON true
    ORDER BY u.id DESC
    LIMIT ${ADMIN_USERS_LIMIT};
  `)).rows;

  const userIds = rawUsers.map((r: any) => Number(r.id));
  const referralTreesByOwner = await getReferralTreesForOwners(userIds).catch(() => new Map<number, ReferralNode[]>());
  const passkeyRows = userIds.length > 0
    ? (await pool.query(
      `SELECT
         id,
         user_id,
         credential_id,
         counter,
         device_type,
         backed_up,
         transports,
         created_at,
         last_used_at
       FROM user_passkeys
       WHERE user_id = ANY($1::bigint[])
       ORDER BY user_id ASC, id ASC`,
      [userIds],
    )).rows
    : [];
  const authRows = userIds.length > 0
    ? (await pool.query(
      `SELECT * FROM (
         SELECT
           ae.user_id,
           ae.auth_method,
           ae.succeeded,
           ae.failure_reason,
           ae.created_at,
           ROW_NUMBER() OVER (PARTITION BY ae.user_id ORDER BY ae.created_at DESC) AS rn
         FROM auth_events ae
         WHERE ae.user_id = ANY($1::bigint[])
       ) t
       WHERE t.rn <= 5
       ORDER BY t.user_id ASC, t.created_at DESC`,
      [userIds],
    )).rows
    : [];

  const passkeysByUser = new Map<number, PasskeyDetail[]>();
  for (const row of passkeyRows) {
    const uid = Number(row.user_id);
    const list = passkeysByUser.get(uid) ?? [];
    list.push({
      id: Number(row.id),
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
      lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
      counter: Number(row.counter ?? 0),
      deviceType: row.device_type ? String(row.device_type) : null,
      backedUp: row.backed_up === null || row.backed_up === undefined ? null : Boolean(row.backed_up),
      transports: Array.isArray(row.transports) ? row.transports.map((v: unknown) => String(v)) : [],
      credentialShort: shortCredentialId(String(row.credential_id ?? "")),
    });
    passkeysByUser.set(uid, list);
  }

  const authByUser = new Map<number, AuthEventSummary[]>();
  for (const row of authRows) {
    const uid = Number(row.user_id);
    const list = authByUser.get(uid) ?? [];
    list.push({
      authMethod: String(row.auth_method ?? "UNKNOWN"),
      succeeded: Boolean(row.succeeded),
      failureReason: row.failure_reason ? String(row.failure_reason) : null,
      createdAt: new Date(row.created_at).toISOString(),
    });
    authByUser.set(uid, list);
  }

  const usersAll: AdminUser[] = rawUsers.map((r: any) => {
    const passkeyCount = Number(r.passkey_count ?? 0);
    const passkeyLastUsedAt = r.passkey_last_used_at ? new Date(r.passkey_last_used_at).toISOString() : null;
    const passkeyCoverage = computeCoverage({
      passkeyCount,
      hasPlatform: Boolean(r.has_platform),
      hasCrossPlatform: Boolean(r.has_cross_platform),
    });
    const liveBalance = liveBalancesByUser.get(Number(r.id));
    return {
      id: Number(r.id),
      phone: String(r.phone),
      name: r.name ? String(r.name) : null,
      username: r.username ? String(r.username) : null,
      adminNote: r.admin_note ? String(r.admin_note) : null,
      role: String(r.role),
      isAmbassador: Boolean(r.is_ambassador),
      address: r.address ? String(r.address) : null,
      walletLybiBalance: (() => {
        const live = liveBalance;
        if (live) return live.lybiBalance;
        const snap = Number(r.snapshot_lybi_balance ?? NaN);
        return Number.isFinite(snap) ? Math.max(snap, 0) : null;
      })(),
      walletAdaBalance: (() => {
        const live = liveBalance;
        return live ? live.adaBalance : null;
      })(),
      walletTotalUsd: (() => {
        const live = liveBalance;
        if (live && live.totalUsd !== null) return live.totalUsd;
        const snap = Number(r.snapshot_total_usd ?? NaN);
        return Number.isFinite(snap) ? Math.max(snap, 0) : null;
      })(),
      walletBalanceUpdatedAt: (() => {
        const live = liveBalance;
        if (live) return live.updatedAt;
        return r.snapshot_updated_at ? new Date(r.snapshot_updated_at).toISOString() : null;
      })(),
      walletBalanceSource: liveBalancesByUser.has(Number(r.id)) ? "live" : (r.snapshot_updated_at ? "snapshot" : "none"),
      passkeyCount,
      passkeyLastUsedAt,
      passkeyCoverage,
      risk: computeRisk(passkeyCount, passkeyLastUsedAt),
      lastAuthMethod: r.last_auth_method ? String(r.last_auth_method) : null,
      lastAuthAt: r.last_auth_at ? new Date(r.last_auth_at).toISOString() : null,
      lastAuthSucceeded:
        r.last_auth_succeeded === null || r.last_auth_succeeded === undefined
          ? null
          : Boolean(r.last_auth_succeeded),
      passkeys: passkeysByUser.get(Number(r.id)) ?? [],
      recentAuthEvents: authByUser.get(Number(r.id)) ?? [],
      referralTree: referralTreesByOwner.get(Number(r.id)) ?? [],
    };
  });
  const users = applyUserFilter(usersAll, filter);
  const activitySyncCronStatus = await getActivitySyncCronStatus().catch(() => null) as ActivitySyncCronStatusView;

  const nav = (await pool.query(`
    SELECT fund, nav_date, nav_usd
    FROM fund_nav
    WHERE fund='LYBI'
    ORDER BY nav_date DESC
    LIMIT 30;
  `)).rows;

  const latestNav = nav.length > 0 ? nav[0] : null;

  let adaUsd: number | null = null;
  let lybiAda: number | null = null;
  let lybiUsd: number | null = null;
  let priceSource: "mayz" | "mayz_cache" | null = null;
  let mayzAsOf: string | null = null;

  try {
    const [adaUsdLive, lybiAdaSnapshot] = await Promise.all([
      fetchAdaUsdPrice().catch(() => null),
      getLybiAdaPrimarySnapshot().catch(() => null),
    ]);
    const mayzNavAda = lybiAdaSnapshot?.navAda ?? null;
    mayzAsOf = lybiAdaSnapshot?.asOf ?? lybiAdaSnapshot?.fetchedAt ?? null;

    const liveAdaUsd = adaUsdLive && adaUsdLive > 0 ? adaUsdLive : null;
    const liveLybiAda = mayzNavAda && mayzNavAda > 0 ? mayzNavAda : null;
    if (liveAdaUsd && liveLybiAda) {
      adaUsd = liveAdaUsd;
      lybiAda = liveLybiAda;
      lybiUsd = liveLybiAda * liveAdaUsd;
      priceSource = "mayz";
    } else {
      const coherentFallback = await getLatestCoherentLybiPricePair().catch(() => null);
      if (coherentFallback) {
        adaUsd = coherentFallback.adaUsd;
        lybiAda = coherentFallback.navAda;
        lybiUsd = coherentFallback.navUsd;
        priceSource = "mayz_cache";
      } else {
        adaUsd = liveAdaUsd;
        if (liveLybiAda) {
          lybiAda = liveLybiAda;
          priceSource = "mayz";
          if (adaUsd && adaUsd > 0) lybiUsd = lybiAda * adaUsd;
        }
      }
    }
  } catch {
    // ignore
  }

  const cacheKeys = [
    "ada-usd:dashboard",
    MAYZ_SNAPSHOT_CACHE_KEY,
    LYBI_REFRESH_STATUS_CACHE_KEY,
    "blockfrost:lybi-composition:trusted",
    "lybi:estimated-apr:liqwid",
  ];
  const cacheRows = (await pool.query(
    `SELECT DISTINCT ON (cache_key) cache_key, cache_date, payload_json, updated_at
     FROM daily_cache
     WHERE cache_key = ANY($1::text[])
     ORDER BY cache_key, cache_date DESC`,
    [cacheKeys],
  )).rows;
  const cacheByKey = new Map<string, CacheMeta>();
  for (const row of cacheRows) {
    cacheByKey.set(String(row.cache_key), {
      cacheDate: row.cache_date ? String(row.cache_date).slice(0, 10) : null,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      payload: row.payload_json,
    });
  }

  const compositionCache = cacheByKey.get("blockfrost:lybi-composition:trusted");
  const compositionPayload = compositionCache?.payload as {
    asOf?: string;
    source?: string;
    slices?: Array<{ symbol: string; percent: number }>;
  } | undefined;
  const compositionValue = Array.isArray(compositionPayload?.slices)
    ? compositionPayload!.slices
      .map((s) => `${String(s.symbol)} ${Number(s.percent).toFixed(2)}%`)
      .join(" · ")
    : "—";

  const apyCache = cacheByKey.get("lybi:estimated-apr:liqwid");
  const apyPayload = apyCache?.payload as {
    asOf?: string;
    source?: string;
    aprAnnual?: number;
    components?: Array<{ symbol: string; supplyApy: number }>;
  } | undefined;
  const apyComponentsValue = Array.isArray(apyPayload?.components)
    ? apyPayload!.components
      .map((c) => `${String(c.symbol)} ${(Number(c.supplyApy) * 100).toFixed(2)}%`)
      .join(" · ")
    : "—";

  const adaCache = cacheByKey.get("ada-usd:dashboard");
  const mayzCache = cacheByKey.get(MAYZ_SNAPSHOT_CACHE_KEY);
  let lybiRefreshCache = cacheByKey.get(LYBI_REFRESH_STATUS_CACHE_KEY);
  const mayzCachePayload = mayzCache?.payload as {
    navAda?: number | string;
    asOf?: string | null;
    fetchedAt?: string | null;
  } | undefined;
  let lybiRefreshPayload = lybiRefreshCache?.payload as LybiRefreshStatusPayload | undefined;

  if (!lybiRefreshCache) {
    const bootstrap = await refreshLybiPriceNow().catch(() => null);
    if (bootstrap) {
      lybiRefreshPayload = {
        ok: bootstrap.ok,
        liveSourceUsed: bootstrap.liveSourceUsed,
        fallbackUsed: bootstrap.fallbackUsed,
        navAda: bootstrap.navAda,
        adaUsd: bootstrap.adaUsd,
        navUsd: bootstrap.navUsd,
        message: bootstrap.message,
        refreshedAt: bootstrap.refreshedAt,
      };
      lybiRefreshCache = {
        cacheDate: bootstrap.refreshedAt.slice(0, 10),
        updatedAt: bootstrap.refreshedAt,
        payload: lybiRefreshPayload,
      };
      if ((!lybiAda || lybiAda <= 0) && bootstrap.navAda && bootstrap.navAda > 0) {
        lybiAda = bootstrap.navAda;
        priceSource = bootstrap.liveSourceUsed ? "mayz" : "mayz_cache";
      }
      if ((!adaUsd || adaUsd <= 0) && bootstrap.adaUsd && bootstrap.adaUsd > 0) {
        adaUsd = bootstrap.adaUsd;
      }
      if ((!lybiUsd || lybiUsd <= 0) && bootstrap.navUsd && bootstrap.navUsd > 0) {
        lybiUsd = bootstrap.navUsd;
      }
    }
  }

  if ((!lybiAda || lybiAda <= 0) && mayzCachePayload) {
    const cachedNavAda = Number(mayzCachePayload.navAda ?? NaN);
    if (Number.isFinite(cachedNavAda) && cachedNavAda > 0) {
      lybiAda = cachedNavAda;
      priceSource = "mayz_cache";
      mayzAsOf = mayzCachePayload.asOf
        ?? mayzCachePayload.fetchedAt
        ?? mayzCache?.updatedAt
        ?? mayzCache?.cacheDate
        ?? null;
    }
  }

  if ((!adaUsd || adaUsd <= 0) && adaCache) {
    const cachedAda = Number(adaCache.payload ?? NaN);
    if (Number.isFinite(cachedAda) && cachedAda > 0) {
      adaUsd = cachedAda;
    }
  }

  if (lybiAda && lybiAda > 0 && adaUsd && adaUsd > 0) {
    lybiUsd = lybiAda * adaUsd;
  }

  const lybiUpdatedAt = (() => {
    if (priceSource === "mayz" || priceSource === "mayz_cache") return formatUtc(mayzAsOf ?? nowIso);
    return "—";
  })();

  const refreshUpdatedAtIso = lybiRefreshPayload?.refreshedAt
    ?? lybiRefreshCache?.updatedAt
    ?? null;
  const refreshAgeMs = refreshUpdatedAtIso ? Date.now() - new Date(refreshUpdatedAtIso).getTime() : Number.POSITIVE_INFINITY;
  const refreshIsStale = !Number.isFinite(refreshAgeMs) || refreshAgeMs > 2 * 60 * 60 * 1000;
  const refreshUsesFallbackOnly = Boolean(lybiRefreshPayload?.fallbackUsed) && !Boolean(lybiRefreshPayload?.liveSourceUsed);

  const lybiRefreshAlert = (() => {
    if (!lybiRefreshPayload && !lybiRefreshCache) {
      return {
        level: "warn" as const,
        title: "LYBI hourly refresh has not run yet",
        detail: "No hourly refresh status found. Configure CRON_SECRET and trigger /api/cron/hourly-lybi-price.",
      };
    }
    if (lybiRefreshPayload?.ok === false) {
      return {
        level: "error" as const,
        title: "LYBI hourly refresh failed",
        detail: String(lybiRefreshPayload.message ?? "unknown_error"),
      };
    }
    if (refreshUsesFallbackOnly) {
      const liveProbeOkNow = priceSource === "mayz" && !!lybiAda && lybiAda > 0;
      return {
        level: liveProbeOkNow ? ("warn" as const) : ("warn" as const),
        title: liveProbeOkNow
          ? "Last hourly run used fallback, but MAYZ live probe is currently reachable"
          : "LYBI refresh is using cache fallback",
        detail: liveProbeOkNow
          ? "The cron run likely timed out or had a transient upstream block. This page can currently reach MAYZ live. Increasing cron retries/timeouts should reduce false fallback alerts."
          : "MAYZ live source was unavailable in the last run. Cached LYBI ADA price is being used.",
      };
    }
    if (refreshIsStale) {
      return {
        level: "warn" as const,
        title: "LYBI hourly refresh is stale",
        detail: `Last update: ${formatUtc(refreshUpdatedAtIso)}.`,
      };
    }
    return null;
  })();

  const provenanceRows: ProvenanceRow[] = [
    {
      datum: "ADA/USD",
      value: adaUsd && adaUsd > 0 ? `$${adaUsd.toFixed(4)}` : "—",
      source: "Live FX APIs",
      updatedAt: formatUtc(adaCache?.updatedAt ?? adaCache?.cacheDate ?? nowIso),
      fetchKey: "ada_usd",
    },
    {
      datum: "LYBI price in ADA",
      value: lybiAda && lybiAda > 0 ? lybiAda.toFixed(2) : "—",
      source: formatPriceSource(priceSource),
      updatedAt: lybiUpdatedAt,
      fetchKey: "lybi_price",
    },
    {
      datum: "LYBI price in USD",
      value: lybiUsd && lybiUsd > 0 ? `$${lybiUsd.toFixed(4)}` : "—",
      source: formatPriceSource(priceSource),
      updatedAt: lybiUpdatedAt,
      fetchKey: "lybi_price",
    },
    {
      datum: "LYBI NAV (fund_nav)",
      value: latestNav ? `$${Number(latestNav.nav_usd).toFixed(4)}` : "—",
      source: "fund_nav",
      updatedAt: formatNavDateUtc(latestNav?.nav_date),
      fetchKey: "nav",
    },
    {
      datum: "LYBI hourly refresh status",
      value: lybiRefreshPayload
        ? (lybiRefreshPayload.ok === false
          ? "ERROR"
          : (refreshUsesFallbackOnly ? "FALLBACK" : "OK"))
        : "—",
      source: "Vercel Cron (/api/cron/hourly-lybi-price)",
      updatedAt: formatUtc(refreshUpdatedAtIso),
      fetchKey: "lybi_price",
    },
    {
      datum: "LYBI composition weights",
      value: compositionValue,
      source: String(compositionPayload?.source ?? "Liqwid v2 + Blockfrost"),
      updatedAt: formatUtc(compositionPayload?.asOf ?? compositionCache?.updatedAt ?? compositionCache?.cacheDate ?? null),
      fetchKey: "composition",
    },
    {
      datum: "Estimated LYBI APY (weighted)",
      value:
        apyPayload && Number.isFinite(Number(apyPayload.aprAnnual))
          ? `${(Number(apyPayload.aprAnnual) * 100).toFixed(2)}%`
          : "—",
      source: String(apyPayload?.source ?? "Liqwid v2"),
      updatedAt: formatUtc(apyPayload?.asOf ?? apyCache?.updatedAt ?? apyCache?.cacheDate ?? null),
      fetchKey: "apy",
    },
    {
      datum: "APY by component",
      value: apyComponentsValue,
      source: String(apyPayload?.source ?? "Liqwid v2"),
      updatedAt: formatUtc(apyPayload?.asOf ?? apyCache?.updatedAt ?? apyCache?.cacheDate ?? null),
      fetchKey: "apy",
    },
  ];

  const filterStats = {
    all: usersAll.length,
    no_passkey: usersAll.filter((u) => u.passkeyCount <= 0).length,
    no_wallet: usersAll.filter((u) => !u.address).length,
    passkey_stale: usersAll.filter((u) => {
      if (!u.passkeyLastUsedAt) return false;
      const ms = new Date(u.passkeyLastUsedAt).getTime();
      if (!Number.isFinite(ms)) return false;
      return (Date.now() - ms) / (24 * 60 * 60 * 1000) > 30;
    }).length,
    never_passkey: usersAll.filter((u) => u.passkeyCount > 0 && !u.passkeyLastUsedAt).length,
    admins: usersAll.filter((u) => u.role === "ADMIN").length,
    users: usersAll.filter((u) => u.role !== "ADMIN").length,
  };

  const lybiTotalAcrossUsers = usersAll.reduce((sum, u) => {
    const lybi = Number(u.walletLybiBalance ?? 0);
    return sum + (Number.isFinite(lybi) && lybi > 0 ? lybi : 0);
  }, 0);

  const lybiParticipationRows: LybiParticipationRow[] = lybiTotalAcrossUsers > 0
    ? usersAll
      .filter((u) => Number(u.walletLybiBalance ?? 0) > 0)
      .sort((a, b) => Number(b.walletLybiBalance ?? 0) - Number(a.walletLybiBalance ?? 0))
      .slice(0, 20)
      .map((u) => {
        const lybi = Number(u.walletLybiBalance ?? 0);
        const usd = Number(u.walletTotalUsd ?? NaN);
        return {
          userId: u.id,
          label:
            (u.name && String(u.name).trim())
            || (u.username && String(u.username).trim())
            || u.phone
            || `User #${u.id}`,
          lybi,
          percent: lybiTotalAcrossUsers > 0 ? (lybi / lybiTotalAcrossUsers) * 100 : 0,
          usd: Number.isFinite(usd) ? usd : null,
        };
      })
    : [];

  return {
    users,
    usersAll,
    filterStats,
    nav,
    latestNav,
    adaUsd,
    lybiAda,
    lybiUsd,
    priceSource,
    provenanceRows,
    lybiRefreshAlert,
    activitySyncCronStatus,
    lybiTotalAcrossUsers,
    lybiParticipationRows,
  };
}

type AdminPageProps = {
  searchParams?: {
    fetchStatus?: string | string[];
    fetchKey?: string | string[];
    fetchMessage?: string | string[];
    authStatus?: string | string[];
    authMessage?: string | string[];
    userFilter?: string | string[];
  };
};

function getSearchValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function asUserFilter(value: string): UserFilter {
  const v = value.trim() as UserFilter;
  const allowed: UserFilter[] = [
    "all",
    "no_passkey",
    "no_wallet",
    "passkey_stale",
    "never_passkey",
    "admins",
    "users",
  ];
  return allowed.includes(v) ? v : "all";
}

export default async function AdminPage({ searchParams }: AdminPageProps) {
  const token = getAuthCookie();
  if (!token) redirect("/admin/login");
  try {
    const auth = await verifyToken(token);
    if (auth.role !== "ADMIN") redirect("/dashboard");
  } catch {
    redirect("/admin/login");
  }

  const activeUserFilter = asUserFilter(getSearchValue(searchParams?.userFilter));
  const {
    users,
    usersAll,
    filterStats,
    nav,
    latestNav,
    adaUsd,
    lybiAda,
    lybiUsd,
    priceSource,
    provenanceRows,
    lybiRefreshAlert,
    activitySyncCronStatus,
    lybiTotalAcrossUsers,
    lybiParticipationRows,
  } = await getData(activeUserFilter);
  const fetchStatus = getSearchValue(searchParams?.fetchStatus);
  const fetchKey = getSearchValue(searchParams?.fetchKey);
  const fetchMessage = getSearchValue(searchParams?.fetchMessage);
  const authStatus = getSearchValue(searchParams?.authStatus);
  const authMessage = getSearchValue(searchParams?.authMessage);
  const showFetchBanner = fetchStatus === "ok" || fetchStatus === "error";
  const showAuthBanner = authStatus === "ok" || authStatus === "error";

  return (
    <>
      {/* ── Navbar ── */}
      <nav className="navbar">
        <span className="navbar-logo">cashbridge</span>
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <span className="badge">ADMIN</span>
          <form method="POST" action="/api/auth/logout">
            <button className="btn btn-secondary btn-sm" type="submit">
              Log out
            </button>
          </form>
        </div>
      </nav>

      {/* ── Hero ── */}
      <div className="dashboard-hero">
        <div className="container">
          <p className="dashboard-hero__greeting">Control Panel</p>
          <h1 className="dashboard-hero__name">Admin Dashboard</h1>
        </div>
      </div>

      <div className="container" style={{ paddingTop: 32, display: "flex", flexDirection: "column", gap: 8 }}>
        {showFetchBanner && (
          <div
            style={{
              marginBottom: 12,
              borderRadius: 10,
              border: fetchStatus === "ok" ? "1px solid #BBF7D0" : "1px solid #FECDD3",
              background: fetchStatus === "ok" ? "#F0FFF4" : "#FFF1F2",
              color: fetchStatus === "ok" ? "#166534" : "#BE123C",
              padding: "10px 12px",
              fontSize: 13,
            }}
          >
            <strong>{fetchStatus === "ok" ? "FETCH OK" : "FETCH ERROR"}</strong>
            {fetchKey ? ` [${fetchKey}]` : ""} {fetchMessage || ""}
          </div>
        )}
        {showAuthBanner && (
          <div
            style={{
              marginBottom: 12,
              borderRadius: 10,
              border: authStatus === "ok" ? "1px solid #BBF7D0" : "1px solid #FECDD3",
              background: authStatus === "ok" ? "#F0FFF4" : "#FFF1F2",
              color: authStatus === "ok" ? "#166534" : "#BE123C",
              padding: "10px 12px",
              fontSize: 13,
            }}
          >
            <strong>{authStatus === "ok" ? "AUTH OK" : "AUTH ERROR"}</strong> {authMessage || ""}
          </div>
        )}
        {lybiRefreshAlert && (
          <div
            style={{
              marginBottom: 12,
              borderRadius: 10,
              border: lybiRefreshAlert.level === "error" ? "1px solid #FECDD3" : "1px solid #FDE68A",
              background: lybiRefreshAlert.level === "error" ? "#FFF1F2" : "#FFFBEB",
              color: lybiRefreshAlert.level === "error" ? "#BE123C" : "#92400E",
              padding: "10px 12px",
              fontSize: 13,
            }}
          >
            <strong>{lybiRefreshAlert.title}</strong> {lybiRefreshAlert.detail}
          </div>
        )}

        <div
          className="admin-section"
          style={{ order: 2 }}
        >
          <div className="admin-section__header">
            <h2 style={{ margin: 0 }}>Activity Sync Cron Status</h2>
            <p className="muted text-sm" style={{ marginTop: 4 }}>
              Background watcher for on-chain activity detection and notifications
            </p>
          </div>
          <div className="admin-section__body">
            {!activitySyncCronStatus && (
              <p className="muted text-sm">
                No activity sync cron status found yet. Trigger <code>/api/cron/activity-sync</code> with <code>CRON_SECRET</code>.
              </p>
            )}
            {activitySyncCronStatus && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12 }}>
                <div><span className="muted text-xs">Last start</span><div>{formatUtc(activitySyncCronStatus.startedAt)}</div></div>
                <div><span className="muted text-xs">Last finish</span><div>{formatUtc(activitySyncCronStatus.finishedAt)}</div></div>
                <div><span className="muted text-xs">Processed</span><div><strong>{activitySyncCronStatus.processed}</strong></div></div>
                <div><span className="muted text-xs">Success</span><div><strong>{activitySyncCronStatus.success}</strong></div></div>
                <div><span className="muted text-xs">Failed</span><div><strong>{activitySyncCronStatus.failed}</strong></div></div>
                <div><span className="muted text-xs">Batch size</span><div><strong>{activitySyncCronStatus.batchSize}</strong></div></div>
                <div><span className="muted text-xs">Wrapped cursor</span><div>{activitySyncCronStatus.wrapped ? "yes" : "no"}</div></div>
                <div><span className="muted text-xs">Next cursor</span><div className="mono">{activitySyncCronStatus.nextCursor}</div></div>
              </div>
            )}
            {activitySyncCronStatus && activitySyncCronStatus.failedUsers.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <p className="field-label" style={{ marginBottom: 6 }}>Last failures</p>
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {activitySyncCronStatus.failedUsers.slice(0, 5).map((f) => (
                    <li key={`${f.userId}-${f.error}`} className="text-sm">
                      User #{f.userId}: {f.error}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>

        {/* ── Top row: Record NAV ── */}
        <div className="row" style={{ alignItems: "flex-start", order: 4 }}>
          <div className="admin-section" style={{ flex: "1 1 100%" }}>
            <div className="admin-section__header">
              <h2 style={{ margin: 0 }}>Record LYBI NAV</h2>
              <p className="muted text-sm" style={{ marginTop: 4 }}>
                Enter the price from the MAYZ dapp — ADA is easier, USD auto-computes.
              </p>
              <a
                href={MAYZ_DAPP_PAGE}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary btn-sm"
                style={{ marginTop: 8, display: "inline-block", textDecoration: "none" }}
              >
                Check current price on MAYZ dapp &rarr;
              </a>
            </div>
            <div className="admin-section__body">
              <div style={{
                background: "#F8FAFC",
                border: "1px solid #E2E8F0",
                borderRadius: 10,
                padding: "12px 14px",
                marginBottom: 16,
              }}>
                <div style={{ fontSize: 12, color: "#64748B", marginBottom: 6 }}>
                  Live price summary {priceSource ? `(${formatPriceSource(priceSource)})` : ""}
                </div>
                <div style={{ fontSize: 14, lineHeight: 1.8 }}>
                  <div>Precio de ADA: {adaUsd && adaUsd > 0 ? `$${adaUsd.toFixed(4)}` : "—"}</div>
                  <div>Precio de LYBI expresado en ADA: {lybiAda && lybiAda > 0 ? lybiAda.toFixed(2) : "—"}</div>
                  <div>Precio de LYBI expresado en USD: {lybiUsd && lybiUsd > 0 ? `$${lybiUsd.toFixed(2)}` : "—"}</div>
                </div>
              </div>

              {latestNav && (
                <div style={{
                  background: "#FFF8E1",
                  border: "1px solid #F9A825",
                  borderRadius: 8,
                  padding: "10px 14px",
                  marginBottom: 16,
                  fontSize: 13,
                }}>
                  <strong>Current DB price:</strong>{" "}
                  <span className="mono">${String(latestNav.nav_usd)}</span>{" "}
                  <span className="muted">USD (recorded {String(latestNav.nav_date).slice(0, 10)})</span>
                  <br />
                  <span className="muted" style={{ fontSize: 12 }}>
                    If this looks wrong, update it below using today&apos;s price from MAYZ dapp.
                  </span>
                </div>
              )}
              <form method="POST" action="/api/admin/funds/lybi/nav">
                <div className="form-group">
                  <label>Date</label>
                  <input
                    className="input"
                    name="date"
                    placeholder="2026-02-15"
                    pattern="\d{4}-\d{2}-\d{2}"
                    required
                  />
                </div>
                <div className="form-group">
                  <label>Price in ADA <span className="muted text-xs">(recommended — auto-converts to USD)</span></label>
                  <input
                    className="input"
                    name="navAda"
                    placeholder="36.83"
                    type="number"
                    step="any"
                    min="0"
                  />
                </div>
                <div className="form-group">
                  <label>Price in USD <span className="muted text-xs">(optional — use if ADA rate is wrong)</span></label>
                  <input
                    className="input"
                    name="navUsd"
                    placeholder="10.43"
                    type="number"
                    step="any"
                    min="0"
                  />
                </div>
                <button className="btn btn-primary" type="submit">
                  Save NAV
                </button>
              </form>

              {nav.length > 0 && (
                <div style={{ marginTop: 20 }}>
                  <p className="field-label" style={{ marginBottom: 8 }}>Recent entries</p>
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>NAV (USD)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {nav.slice(0, 7).map((n: any) => (
                        <tr key={`${n.fund}-${n.nav_date}`}>
                          <td>{String(n.nav_date).slice(0, 10)}</td>
                          <td className="mono">{String(n.nav_usd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {nav.length === 0 && (
                <p className="muted text-sm" style={{ marginTop: 16 }}>
                  No NAV entries yet. Add at least 2 consecutive days to enable APY.
                </p>
              )}
            </div>
          </div>
        </div>

        {/* ── Data provenance ── */}
        <div className="admin-section" style={{ order: 5 }}>
          <div className="admin-section__header">
            <h2 style={{ margin: 0 }}>Data Sources & Last Update</h2>
            <p className="muted text-sm" style={{ marginTop: 4 }}>
              Current values, source used, and latest update timestamp (UTC) for each key dataset
            </p>
          </div>
          <div className="admin-section__body">
            <div className="row" style={{ alignItems: "flex-start" }}>
              <div style={{ flex: "2 1 680px" }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Data</th>
                      <th>Current value</th>
                      <th>Source</th>
                      <th>Last update (UTC)</th>
                      <th>Fetch now</th>
                    </tr>
                  </thead>
                  <tbody>
                    {provenanceRows.map((row) => (
                      <tr key={row.datum}>
                        <td>{row.datum}</td>
                        <td>{row.value}</td>
                        <td>{row.source}</td>
                        <td>{row.updatedAt}</td>
                        <td>
                          <AdminFetchForm fetchKey={row.fetchKey} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div style={{ flex: "1 1 320px" }}>
                <p className="field-label" style={{ marginBottom: 8 }}>Source legend</p>
                <div style={{ border: "1px solid #E5E7EB", borderRadius: 10, padding: 12 }}>
                  {SOURCE_LEGEND.map((item) => (
                    <div key={item.source} style={{ marginBottom: 10 }}>
                      <div style={{ fontWeight: 600 }}>{item.source}</div>
                      <div className="muted text-sm">{item.detail}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* ── Users table ── */}
        <div className="admin-section" style={{ order: 1 }}>
          <div className="admin-section__header">
            <h2 style={{ margin: 0 }}>Users</h2>
            <p className="muted text-sm" style={{ marginTop: 4 }}>
              Showing {users.length} of {usersAll.length} users
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
              {[
                { key: "all", label: `All (${filterStats.all})` },
                { key: "no_passkey", label: `No passkey (${filterStats.no_passkey})` },
                { key: "no_wallet", label: `No wallet (${filterStats.no_wallet})` },
                { key: "passkey_stale", label: `Passkey stale 30d+ (${filterStats.passkey_stale})` },
                { key: "never_passkey", label: `Never used passkey (${filterStats.never_passkey})` },
                { key: "admins", label: `Admins (${filterStats.admins})` },
                { key: "users", label: `Users (${filterStats.users})` },
              ].map((f) => {
                const active = activeUserFilter === f.key;
                return (
                  <a
                    key={f.key}
                    href={`/admin?userFilter=${encodeURIComponent(f.key)}`}
                    className="btn btn-secondary btn-sm"
                    style={{
                      textDecoration: "none",
                      background: active ? "#111827" : undefined,
                      color: active ? "#fff" : undefined,
                      borderColor: active ? "#111827" : undefined,
                    }}
                  >
                    {f.label}
                  </a>
                );
              })}
            </div>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>User</th>
                  <th>Role / Program</th>
                  <th>Wallet</th>
                  <th>Passkeys</th>
                  <th>Last passkey</th>
                  <th>Coverage</th>
                  <th>Last login</th>
                  <th>Risk</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u: any) => (
                  [
                    <tr key={u.id}>
                      <td className="muted text-sm">{u.id}</td>
                      <td>
                        <div>{u.phone}</div>
                        <div className="muted text-xs">{u.username ?? "—"}</div>
                        <div className="muted text-xs">{u.name ?? "—"}</div>
                        <div className="muted text-xs">Note: {u.adminNote ?? "—"}</div>
                      </td>
                      <td>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                          <span className={`badge${u.role === "ADMIN" ? "" : ""}`}>
                            {u.role}
                          </span>
                          <span
                            className="badge"
                            style={{
                              background: u.isAmbassador ? "#F0FDF4" : "#F9FAFB",
                              color: u.isAmbassador ? "#166534" : "#6B7280",
                              borderColor: u.isAmbassador ? "#BBF7D0" : "#E5E7EB",
                            }}
                          >
                            {u.isAmbassador ? "AMBASSADOR" : "STANDARD"}
                          </span>
                        </div>
                      </td>
                      <td
                        className="mono"
                        style={{
                          maxWidth: 220,
                          overflow: "hidden",
                        }}
                      >
                        <div
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                          title={u.address ?? "—"}
                        >
                          {u.address ?? <span className="muted">—</span>}
                        </div>
                        <div className="muted text-xs" style={{ marginTop: 4, whiteSpace: "normal" }}>
                          LYBI: <strong>{u.walletLybiBalance === null ? "—" : formatLybi(u.walletLybiBalance)}</strong>
                        </div>
                        <div className="muted text-xs" style={{ whiteSpace: "normal" }}>
                          ADA: <strong>{u.walletAdaBalance === null ? "—" : formatAda(u.walletAdaBalance)}</strong>
                        </div>
                        <div className="muted text-xs" style={{ whiteSpace: "normal" }}>
                          USD est: <strong>{u.walletTotalUsd === null ? "—" : formatUsd(u.walletTotalUsd)}</strong>
                        </div>
                        <div className="muted text-xs" style={{ whiteSpace: "normal" }}>
                          Source: <strong>{u.walletBalanceSource}</strong>
                          {u.walletBalanceUpdatedAt ? ` · ${formatUtc(u.walletBalanceUpdatedAt)}` : ""}
                        </div>
                      </td>
                      <td>{u.passkeyCount}</td>
                      <td>{formatUtc(u.passkeyLastUsedAt)}</td>
                      <td>{u.passkeyCoverage}</td>
                      <td>
                        <div>{u.lastAuthMethod ?? "—"}</div>
                        <div className="muted text-xs">
                          {u.lastAuthSucceeded === null
                            ? "—"
                            : u.lastAuthSucceeded
                              ? "success"
                              : "failed"}{" "}
                          {u.lastAuthAt ? `· ${formatUtc(u.lastAuthAt)}` : ""}
                        </div>
                      </td>
                      <td>
                        <span
                          className="badge"
                          style={{
                            background:
                              u.risk === "LOW" ? "#F0FFF4" : u.risk === "MED" ? "#FFFBEB" : "#FFF1F2",
                            color:
                              u.risk === "LOW" ? "#166534" : u.risk === "MED" ? "#92400E" : "#BE123C",
                            borderColor:
                              u.risk === "LOW" ? "#BBF7D0" : u.risk === "MED" ? "#FDE68A" : "#FECDD3",
                          }}
                        >
                          {u.risk}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: "grid", gap: 6, minWidth: 230 }}>
                          <form method="POST" action={`/api/admin/users/${u.id}/note`} className="form-row">
                            <input
                              className="input"
                              name="note"
                              placeholder="Add private note (office only)"
                              defaultValue={u.adminNote ?? ""}
                              style={{ minWidth: 150 }}
                              maxLength={2000}
                            />
                            <button className="btn btn-secondary btn-sm" type="submit">Save note</button>
                          </form>
                          <form method="POST" action={`/api/admin/users/${u.id}/auth`}>
                            <input type="hidden" name="action" value={u.isAmbassador ? "set_ambassador_off" : "set_ambassador_on"} />
                            <button className="btn btn-secondary btn-sm" type="submit">
                              {u.isAmbassador ? "Disable ambassador" : "Enable ambassador"}
                            </button>
                          </form>
                          <form method="POST" action={`/api/admin/users/${u.id}/auth`}>
                            <input type="hidden" name="action" value="revoke_passkeys" />
                            <button className="btn btn-secondary btn-sm" type="submit">Revoke passkeys</button>
                          </form>
                          <form method="POST" action={`/api/admin/users/${u.id}/auth`}>
                            <input type="hidden" name="action" value="delete_user" />
                            <button
                              className="btn btn-sm"
                              type="submit"
                              style={{
                                borderColor: "#BE123C",
                                color: "#BE123C",
                                background: "#FFF1F2",
                              }}
                            >
                              Delete user
                            </button>
                          </form>
                        </div>
                      </td>
                    </tr>,
                    <tr key={`${u.id}-details`}>
                      <td colSpan={10} style={{ background: "#FAFAFA" }}>
                        <details>
                          <summary style={{ cursor: "pointer", fontWeight: 600 }}>View auth details</summary>
                          <div style={{ marginTop: 12, display: "grid", gap: 16 }}>
                            <div>
                              <p className="field-label" style={{ marginBottom: 8 }}>Registered passkeys</p>
                              {u.passkeys.length === 0 && <p className="muted text-sm">No passkeys registered.</p>}
                              {u.passkeys.length > 0 && (
                                <table className="table">
                                  <thead>
                                    <tr>
                                      <th>Credential</th>
                                      <th>Device</th>
                                      <th>Backed up</th>
                                      <th>Transports</th>
                                      <th>Counter</th>
                                      <th>Created</th>
                                      <th>Last used</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {u.passkeys.map((p: any) => (
                                      <tr key={`${u.id}-pk-${p.id}`}>
                                        <td className="mono">{p.credentialShort}</td>
                                        <td>{p.deviceType ?? "—"}</td>
                                        <td>{p.backedUp === null ? "—" : (p.backedUp ? "yes" : "no")}</td>
                                        <td>{p.transports.length ? p.transports.join(", ") : "—"}</td>
                                        <td>{p.counter}</td>
                                        <td>{formatUtc(p.createdAt)}</td>
                                        <td>{formatUtc(p.lastUsedAt)}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              )}
                            </div>
                            <div>
                              <p className="field-label" style={{ marginBottom: 8 }}>Referral tree</p>
                              {u.referralTree.length === 0 && (
                                <p className="muted text-sm">No referred users yet.</p>
                              )}
                              {u.referralTree.length > 0 && (
                                <ul className="referral-tree">
                                  {u.referralTree.map((node: ReferralNode) => (
                                    <li key={`${u.id}-ref-${node.id}`} className="referral-tree__item">
                                      <div className="referral-node">
                                        <div>
                                          <span className="referral-node__name">{referralName(node)}</span>
                                          <div className="muted text-xs">
                                            {formatLybi(node.depositedLybi)} LYBI · {formatUsd(node.depositedUsd)} ·
                                            fee {formatUsd(node.referralFeeAnnualUsd)}/yr
                                          </div>
                                        </div>
                                        <span className="muted text-xs">{formatUtc(node.createdAt)}</span>
                                      </div>
                                      {node.children.length > 0 && (
                                        <div className="referral-children">
                                          <ul className="referral-tree referral-tree--nested">
                                            {node.children.map((child) => (
                                              <li key={`${u.id}-ref-child-${child.id}`} className="referral-tree__item">
                                                <div className="referral-node">
                                                  <div>
                                                    <span className="referral-node__name">{referralName(child)}</span>
                                                    <div className="muted text-xs">
                                                      {formatLybi(child.depositedLybi)} LYBI · {formatUsd(child.depositedUsd)} ·
                                                      fee {formatUsd(child.referralFeeAnnualUsd)}/yr
                                                    </div>
                                                  </div>
                                                  <span className="muted text-xs">{formatUtc(child.createdAt)}</span>
                                                </div>
                                              </li>
                                            ))}
                                          </ul>
                                        </div>
                                      )}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                            <div>
                              <p className="field-label" style={{ marginBottom: 8 }}>Recent auth events</p>
                              {u.recentAuthEvents.length === 0 && <p className="muted text-sm">No auth events yet.</p>}
                              {u.recentAuthEvents.length > 0 && (
                                <table className="table">
                                  <thead>
                                    <tr>
                                      <th>When (UTC)</th>
                                      <th>Method</th>
                                      <th>Status</th>
                                      <th>Reason</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {u.recentAuthEvents.map((a: any, idx: number) => (
                                      <tr key={`${u.id}-ae-${idx}`}>
                                        <td>{formatUtc(a.createdAt)}</td>
                                        <td>{a.authMethod}</td>
                                        <td>{a.succeeded ? "SUCCESS" : "FAILED"}</td>
                                        <td>{a.failureReason ?? "—"}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              )}
                            </div>
                          </div>
                        </details>
                      </td>
                    </tr>
                  ]
                ))}
                {users.length === 0 && (
                  <tr>
                    <td colSpan={11} className="muted" style={{ textAlign: "center", padding: 32 }}>
                      No users yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="admin-section" style={{ order: 3 }}>
          <div className="admin-section__header">
            <h2 style={{ margin: 0 }}>LYBI Holdings Distribution</h2>
            <p className="muted text-sm" style={{ marginTop: 4 }}>
              Total LYBI across all users and each user&apos;s participation
            </p>
          </div>
          <div className="admin-section__body">
            <div style={{ marginBottom: 12 }}>
              <span className="muted text-xs">Total LYBI held by users</span>
              <div style={{ fontSize: 24, fontWeight: 700 }}>{lybiTotalAcrossUsers.toFixed(6)} LYBI</div>
            </div>
            {lybiParticipationRows.length === 0 && (
              <p className="muted text-sm">No LYBI balances detected across users.</p>
            )}
            {lybiParticipationRows.length > 0 && (
              <div style={{ display: "grid", gap: 8 }}>
                {lybiParticipationRows.map((row) => (
                  <div key={`lybi-share-${row.userId}`} style={{ display: "grid", gap: 4 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ display: "block", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {row.label}
                        </strong>
                        <span className="muted text-xs">User #{row.userId}</span>
                      </div>
                      <div style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <div><strong>{row.lybi.toFixed(6)} LYBI</strong></div>
                        <div className="muted text-xs">
                          {row.percent.toFixed(2)}%
                          {row.usd !== null ? ` · ${formatUsd(row.usd)}` : ""}
                        </div>
                      </div>
                    </div>
                    <div
                      aria-hidden
                      style={{
                        height: 8,
                        borderRadius: 999,
                        background: "#F1F5F9",
                        overflow: "hidden",
                        border: "1px solid #E2E8F0",
                      }}
                    >
                      <div
                        style={{
                          width: `${Math.max(1, Math.min(100, row.percent))}%`,
                          height: "100%",
                          background: "linear-gradient(90deg, #ff375f 0%, #ff6a88 100%)",
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div style={{ height: 40 }} />
      </div>
    </>
  );
}
