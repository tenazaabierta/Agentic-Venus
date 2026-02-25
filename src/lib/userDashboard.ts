import { getPool } from "./db";
import { getAddressBalanceSnapshot, getDailyLybiWalletMovements } from "./blockfrost";
import { getDailyEstimatedLybiApr } from "./lybiApr";
import { getDailyCache, setDailyCache } from "./dailyCache";
import { fetchAdaUsdPrice, getLybiAdaPrimarySnapshot } from "./mayz";
import { calcReferralBonusUsd, getDailyLybiFeeSnapshot } from "./lybiFee";
import { sendUserPushNotificationBestEffort } from "./push";

const LYBI_DECIMALS = 6;
const MIN_LYBI_DELTA = 0.000001;
const MIN_USD_DELTA = 0.0001;
const BALANCE_TIMEOUT_MS = 4500;
const NAV_BOOTSTRAP_ATTEMPT_KEY = "lybi:nav-bootstrap:attempt";

declare global {
  // eslint-disable-next-line no-var
  var __cashbridge_user_activity_has_tx_hash: boolean | undefined;
}

type AttemptPayload = {
  status: "success" | "failed";
  asOf: string;
  reason?: string;
};

function toNumber(n: unknown): number {
  const v = Number(n);
  return Number.isFinite(v) ? v : 0;
}

function toIsoDate(value: unknown): string | null {
  if (!value) return null;
  const s = String(value);
  return s.length >= 10 ? s.slice(0, 10) : null;
}

async function hasUserActivityTxHashColumn(): Promise<boolean> {
  if (typeof globalThis.__cashbridge_user_activity_has_tx_hash === "boolean") {
    return globalThis.__cashbridge_user_activity_has_tx_hash;
  }

  const pool = getPool();
  try {
    const row = (await pool.query(
      `SELECT EXISTS (
         SELECT 1
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'user_activity'
           AND column_name = 'tx_hash'
       ) AS ok`,
    )).rows[0] as { ok?: boolean } | undefined;
    const ok = Boolean(row?.ok);
    globalThis.__cashbridge_user_activity_has_tx_hash = ok;
    return ok;
  } catch {
    globalThis.__cashbridge_user_activity_has_tx_hash = false;
    return false;
  }
}

async function syncUserActivity(args: {
  userId: number;
  wallet: string | null;
  hasTxHashColumn: boolean;
  lybiBalance: number;
  totalUsd: number;
  latestNav: number | null;
  growthDailyRate: number | null;
  growthDate: string | null;
  forceMovementRefresh?: boolean;
}) {
  const pool = getPool();
  const today = new Date().toISOString().slice(0, 10);
  const [referrerRow, lybiFeeSnapshot] = await Promise.all([
    pool.query(`SELECT referred_by FROM users WHERE id = $1 LIMIT 1`, [args.userId]).catch(() => null),
    getDailyLybiFeeSnapshot().catch(() => null),
  ]);
  const referrerId = Number(referrerRow?.rows?.[0]?.referred_by ?? 0);
  const lybiFeeAnnual = Math.max(0, Number(lybiFeeSnapshot?.annualRate ?? 0));
  const latestSnapshot = (await pool.query(
    `SELECT snapshot_date, lybi_balance, total_usd, nav_usd
     FROM user_balance_snapshots
     WHERE user_id = $1
     ORDER BY snapshot_date DESC
     LIMIT 1`,
    [args.userId],
  )).rows[0];

  const prevDate = toIsoDate(latestSnapshot?.snapshot_date);
  const prevLybi = latestSnapshot ? toNumber(latestSnapshot.lybi_balance) : null;
  const prevTotalUsd = latestSnapshot ? toNumber(latestSnapshot.total_usd) : null;
  const prevNavUsd = latestSnapshot ? toNumber(latestSnapshot.nav_usd) : null;

  const creditReferralBonus = async (
    depositUsd: number,
    depositDate: string,
    depositReferenceKey: string,
    depositTxHash: string | null,
  ) => {
    if (!Number.isFinite(referrerId) || referrerId <= 0) return;
    if (!(depositUsd > 0) || !(lybiFeeAnnual > 0)) return;

    const bonusUsd = calcReferralBonusUsd(depositUsd, lybiFeeAnnual);
    if (!(bonusUsd > 0)) return;

    const refReferenceKey = `ref-fee-${depositReferenceKey}`;
    const note = `Referral fee (33% of LYBI fee) from user ${args.userId} deposit`;
    let inserted = false;

    if (args.hasTxHashColumn) {
      const insertResult = await pool.query(
        `INSERT INTO user_activity
           (user_id, activity_type, amount_usd, amount_lybi, tx_hash, note, activity_date, reference_key)
         SELECT $1, 'REFERRAL_BONUS', $2, NULL, $3, $4, $5, $6
         WHERE NOT EXISTS (
           SELECT 1
           FROM user_activity
           WHERE user_id = $1 AND reference_key = $6
         )
         RETURNING id`,
        [referrerId, bonusUsd, depositTxHash, note, depositDate, refReferenceKey],
      );
      inserted = (insertResult.rowCount ?? 0) > 0;
    } else {
      const insertResult = await pool.query(
        `INSERT INTO user_activity
           (user_id, activity_type, amount_usd, amount_lybi, note, activity_date, reference_key)
         SELECT $1, 'REFERRAL_BONUS', $2, NULL, $3, $4, $5
         WHERE NOT EXISTS (
           SELECT 1
           FROM user_activity
           WHERE user_id = $1 AND reference_key = $5
         )
         RETURNING id`,
        [referrerId, bonusUsd, note, depositDate, refReferenceKey],
      );
      inserted = (insertResult.rowCount ?? 0) > 0;
    }

    if (inserted) {
      await pool.query(
        `UPDATE users
         SET bonus_usd = COALESCE(bonus_usd, 0) + $2
         WHERE id = $1`,
        [referrerId, bonusUsd],
      );
    }
  };

  if (prevDate === today && prevLybi !== null) {
    const lybiUnchanged = Math.abs(args.lybiBalance - prevLybi) < MIN_LYBI_DELTA;
    const totalUnchanged = prevTotalUsd !== null && Math.abs(args.totalUsd - prevTotalUsd) < MIN_USD_DELTA;
    const navUnchanged = args.latestNav === null || prevNavUsd === null || Math.abs(args.latestNav - prevNavUsd) < MIN_USD_DELTA;
    // Do not early-return for wallet users: Admin wallet snapshot refreshes can update
    // same-day snapshots before activity rows are recorded. We still need to probe wallet
    // tx movements to materialize activity + notifications.
    if (lybiUnchanged && totalUnchanged && navUnchanged && !args.wallet) return;
  }

  if (!prevDate && args.lybiBalance >= MIN_LYBI_DELTA) {
    const navRef =
      args.latestNav && args.latestNav > 0
        ? args.latestNav
        : args.lybiBalance > 0
          ? args.totalUsd / args.lybiBalance
          : 0;
    const amountUsd = Math.max(args.lybiBalance, 0) * Math.max(navRef, 0);
    const referenceKey = `bootstrap-balance-${today}`;
    if (args.hasTxHashColumn) {
      const insertResult = await pool.query(
        `INSERT INTO user_activity
           (user_id, activity_type, amount_usd, amount_lybi, tx_hash, note, activity_date, reference_key)
         SELECT $1, 'DEPOSIT', $2, $3, NULL, $4, $5, $6
         WHERE NOT EXISTS (
           SELECT 1
           FROM user_activity
           WHERE user_id = $1 AND reference_key = $6
         )
         RETURNING id`,
        [
          args.userId,
          Number.isFinite(amountUsd) ? amountUsd : 0,
          args.lybiBalance,
          "Initial wallet LYBI balance detected",
          today,
          referenceKey,
        ],
      );
      if ((insertResult.rowCount ?? 0) > 0) {
        await creditReferralBonus(amountUsd, today, referenceKey, null);
      }
    } else {
      const insertResult = await pool.query(
        `INSERT INTO user_activity
           (user_id, activity_type, amount_usd, amount_lybi, note, activity_date, reference_key)
         SELECT $1, 'DEPOSIT', $2, $3, $4, $5, $6
         WHERE NOT EXISTS (
           SELECT 1
           FROM user_activity
           WHERE user_id = $1 AND reference_key = $6
         )
         RETURNING id`,
        [
          args.userId,
          Number.isFinite(amountUsd) ? amountUsd : 0,
          args.lybiBalance,
          "Initial wallet LYBI balance detected",
          today,
          referenceKey,
        ],
      );
      if ((insertResult.rowCount ?? 0) > 0) {
        await creditReferralBonus(amountUsd, today, referenceKey, null);
      }
    }
  }

  if (prevDate && prevLybi !== null) {
    const deltaLybi = args.lybiBalance - prevLybi;
    let insertedMovementByTx = false;

    if (args.wallet) {
      let forceMovementRefresh = Boolean(args.forceMovementRefresh);
      if (!forceMovementRefresh && prevDate === today && Math.abs(deltaLybi) < MIN_LYBI_DELTA) {
        const todayTxActivity = await pool.query(
          `SELECT 1
           FROM user_activity
           WHERE user_id = $1
             AND activity_date = $2
             AND reference_key LIKE 'wallet-tx-%'
           LIMIT 1`,
          [args.userId, today],
        ).catch(() => null);
        if (!todayTxActivity || (todayTxActivity.rowCount ?? 0) === 0) {
          forceMovementRefresh = true;
        }
      }
      const movements = await withTimeout(
        getDailyLybiWalletMovements(args.wallet, { forceRefresh: forceMovementRefresh }),
        6500,
      ).catch(() => []);
      const navRef =
        args.latestNav && args.latestNav > 0
          ? args.latestNav
          : args.lybiBalance > 0
            ? args.totalUsd / args.lybiBalance
            : 0;

      for (const movement of movements) {
        const movementDate = toIsoDate(movement.blockTimeIso) ?? today;
        if (prevDate !== today && movementDate <= prevDate) continue;

        let deltaLybiFromTx = 0;
        try {
          deltaLybiFromTx = Number(BigInt(movement.deltaRaw)) / Math.pow(10, LYBI_DECIMALS);
        } catch {
          deltaLybiFromTx = 0;
        }
        if (Math.abs(deltaLybiFromTx) < MIN_LYBI_DELTA) continue;

        const amountLybi = Math.abs(deltaLybiFromTx);
        const amountUsd = amountLybi * Math.max(navRef, 0);
        const type = deltaLybiFromTx > 0 ? "DEPOSIT" : "WITHDRAWAL";
        const note = deltaLybiFromTx > 0 ? "Wallet LYBI incoming transfer" : "Wallet LYBI outgoing transfer";
        const referenceKey = `wallet-tx-${movement.txHash}`;

        if (args.hasTxHashColumn) {
          const insertResult = await pool.query(
            `INSERT INTO user_activity
               (user_id, activity_type, amount_usd, amount_lybi, tx_hash, note, activity_date, reference_key)
             SELECT $1, $2, $3, $4, $5, $6, $7, $8
             WHERE NOT EXISTS (
               SELECT 1
               FROM user_activity
               WHERE user_id = $1 AND reference_key = $8
             )
             RETURNING id`,
            [
              args.userId,
              type,
              Number.isFinite(amountUsd) ? amountUsd : 0,
              amountLybi,
              movement.txHash,
              note,
              movementDate,
              referenceKey,
            ],
          );
          if (type === "DEPOSIT" && (insertResult.rowCount ?? 0) > 0) {
            await creditReferralBonus(amountUsd, movementDate, referenceKey, movement.txHash);
          }
        } else {
          const insertResult = await pool.query(
            `INSERT INTO user_activity
               (user_id, activity_type, amount_usd, amount_lybi, note, activity_date, reference_key)
             SELECT $1, $2, $3, $4, $5, $6, $7
             WHERE NOT EXISTS (
               SELECT 1
               FROM user_activity
               WHERE user_id = $1 AND reference_key = $7
             )
             RETURNING id`,
            [
              args.userId,
              type,
              Number.isFinite(amountUsd) ? amountUsd : 0,
              amountLybi,
              note,
              movementDate,
              referenceKey,
            ],
          );
          if (type === "DEPOSIT" && (insertResult.rowCount ?? 0) > 0) {
            await creditReferralBonus(amountUsd, movementDate, referenceKey, null);
          }
        }
        insertedMovementByTx = true;
      }
    }

    if (!insertedMovementByTx && Math.abs(deltaLybi) >= MIN_LYBI_DELTA) {
      const navRef =
        args.latestNav && args.latestNav > 0
          ? args.latestNav
          : args.lybiBalance > 0
            ? args.totalUsd / args.lybiBalance
            : 0;
      const amountUsd = Math.abs(deltaLybi) * Math.max(navRef, 0);
      const type = deltaLybi > 0 ? "DEPOSIT" : "WITHDRAWAL";
      const note = deltaLybi > 0 ? "Wallet balance increase" : "Wallet balance decrease";

      if (args.hasTxHashColumn) {
        const insertResult = await pool.query(
          `INSERT INTO user_activity
             (user_id, activity_type, amount_usd, amount_lybi, tx_hash, note, activity_date, reference_key)
           SELECT $1, $2, $3, $4, NULL, $5, $6, $7
           WHERE NOT EXISTS (
             SELECT 1
             FROM user_activity
             WHERE user_id = $1 AND reference_key = $7
           )
           RETURNING id`,
          [
            args.userId,
            type,
            Number.isFinite(amountUsd) ? amountUsd : 0,
            Math.abs(deltaLybi),
            note,
            today,
            `balance-delta-${prevDate}-to-${today}`,
          ],
        );
        if (type === "DEPOSIT" && (insertResult.rowCount ?? 0) > 0) {
          await creditReferralBonus(amountUsd, today, `balance-delta-${prevDate}-to-${today}`, null);
        }
      } else {
        const insertResult = await pool.query(
          `INSERT INTO user_activity
             (user_id, activity_type, amount_usd, amount_lybi, note, activity_date, reference_key)
           SELECT $1, $2, $3, $4, $5, $6, $7
           WHERE NOT EXISTS (
             SELECT 1
             FROM user_activity
             WHERE user_id = $1 AND reference_key = $7
           )
           RETURNING id`,
          [
            args.userId,
            type,
            Number.isFinite(amountUsd) ? amountUsd : 0,
            Math.abs(deltaLybi),
            note,
            today,
            `balance-delta-${prevDate}-to-${today}`,
          ],
        );
        if (type === "DEPOSIT" && (insertResult.rowCount ?? 0) > 0) {
          await creditReferralBonus(amountUsd, today, `balance-delta-${prevDate}-to-${today}`, null);
        }
      }
    }
  }

  await pool.query(
    `INSERT INTO user_balance_snapshots
       (user_id, snapshot_date, lybi_balance, total_usd, nav_usd)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, snapshot_date)
     DO UPDATE SET
       lybi_balance = EXCLUDED.lybi_balance,
       total_usd = EXCLUDED.total_usd,
       nav_usd = EXCLUDED.nav_usd,
       updated_at = now()`,
    [args.userId, today, args.lybiBalance, args.totalUsd, args.latestNav],
  );

  if (args.growthDailyRate && args.growthDailyRate > 0 && args.growthDate) {
    const interestBase = args.totalUsd / (1 + args.growthDailyRate);
    const interestUsd = Math.max(interestBase * args.growthDailyRate, 0);
    if (interestUsd > 0) {
      await pool.query(
        `INSERT INTO user_activity
           (user_id, activity_type, amount_usd, amount_lybi, tx_hash, note, activity_date, reference_key)
         SELECT $1, 'DAILY_INTEREST', $2, NULL, NULL, 'Daily APY accrual', $3, $4
         WHERE NOT EXISTS (
           SELECT 1
           FROM user_activity
           WHERE user_id = $1 AND reference_key = $4
         )`,
        [args.userId, interestUsd, args.growthDate, `daily-interest-${args.growthDate}`],
      );
    }
  }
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

async function ensureLatestNavIfMissing(): Promise<void> {
  const attemptedToday = await getDailyCache<AttemptPayload>(NAV_BOOTSTRAP_ATTEMPT_KEY).catch(() => null);
  if (attemptedToday) return;

  const pool = getPool();
  try {
    const [adaUsd, lybiAdaSnapshot] = await Promise.all([
      fetchAdaUsdPrice().catch(() => null),
      getLybiAdaPrimarySnapshot().catch(() => null),
    ]);
    if (adaUsd && adaUsd > 0) {
      await setDailyCache<number>("ada-usd:dashboard", adaUsd).catch(() => undefined);
    }
    const navUsd =
      lybiAdaSnapshot && lybiAdaSnapshot.navAda > 0 && adaUsd && adaUsd > 0
        ? lybiAdaSnapshot.navAda * adaUsd
        : null;
    if (navUsd && navUsd > 0) {
      await pool.query(
        `INSERT INTO fund_nav (fund, nav_usd, nav_date)
         VALUES ('LYBI', $1, CURRENT_DATE)
         ON CONFLICT (fund, nav_date) DO UPDATE SET nav_usd = EXCLUDED.nav_usd`,
        [navUsd],
      );
      await setDailyCache<AttemptPayload>(NAV_BOOTSTRAP_ATTEMPT_KEY, {
        status: "success",
        asOf: new Date().toISOString(),
        reason: "nav_bootstrap_updated_from_mayz_ada",
      }).catch(() => undefined);
      return;
    }
    await setDailyCache<AttemptPayload>(NAV_BOOTSTRAP_ATTEMPT_KEY, {
      status: "failed",
      asOf: new Date().toISOString(),
      reason: "nav_bootstrap_no_live_sources",
    }).catch(() => undefined);
  } catch (err) {
    await setDailyCache<AttemptPayload>(NAV_BOOTSTRAP_ATTEMPT_KEY, {
      status: "failed",
      asOf: new Date().toISOString(),
      reason: err instanceof Error ? err.message.slice(0, 200) : "nav_bootstrap_error",
    }).catch(() => undefined);
  }
}

export type MePayload = {
  user: {
    id: number;
    phone: string;
    name: string | null;
    username: string | null;
    preferred_lang: string;
    role: string;
    bonus_usd: number;
  };
  wallet: string | null;
  lybi: string;
  adaLovelace: string;
  ada: number;
  nav: { navUsd: number | null; date: string } | null;
  valueUsd: number | null;
  bonusUsd: number;
  totalUsd: number;
  apr: number | null;
  growthDailyRate: number | null;
  notificationsUnread: number;
  notifications: Array<{
    id: number;
    kind: string;
    title: string;
    body: string | null;
    readAt: string | null;
    createdAt: string | null;
    payload: {
      activityId: number | null;
      activityType: string | null;
      amountUsd: number | null;
      amountLybi: number | null;
      txHash: string | null;
      activityDate: string | null;
    } | null;
  }>;
  activity: Array<{
    id: number;
    type: string;
    amountUsd: number;
    amountLybi: number | null;
    txHash: string | null;
    note: string | null;
    date: string | null;
    createdAt: string | null;
  }>;
};

async function syncUserNotificationsFromActivity(userId: number): Promise<void> {
  const pool = getPool();
  const inserted = await pool.query(
    `INSERT INTO user_notifications (user_id, kind, title, body, payload_json, dedupe_key)
     SELECT
       $1 AS user_id,
       'ACTIVITY' AS kind,
       CASE ua.activity_type
         WHEN 'DEPOSIT' THEN 'Deposit'
         WHEN 'WITHDRAWAL' THEN 'Withdrawal'
         WHEN 'DAILY_INTEREST' THEN 'Daily interest'
         WHEN 'REFERRAL_BONUS' THEN 'Referral fee'
         ELSE 'Account movement'
       END AS title,
       NULLIF(trim(COALESCE(ua.note, '')), '') AS body,
       jsonb_build_object(
         'activityId', ua.id,
         'activityType', ua.activity_type,
         'amountUsd', ua.amount_usd,
         'amountLybi', ua.amount_lybi,
         'txHash', ua.tx_hash,
         'activityDate', ua.activity_date
       ) AS payload_json,
       'activity:' || ua.id::text AS dedupe_key
     FROM (
       SELECT id, activity_type, amount_usd, amount_lybi, tx_hash, note, activity_date
       FROM user_activity
       WHERE user_id = $1
         AND activity_type <> 'FIRST_LYBI_DEPOSIT'
       ORDER BY activity_date DESC, created_at DESC
       LIMIT 120
     ) ua
     ON CONFLICT (user_id, dedupe_key) DO NOTHING
     RETURNING id, kind, title, body, payload_json, created_at`,
    [userId],
  );
  if (!inserted.rowCount) return;

  const first = inserted.rows[0] as {
    id?: number;
    title?: string;
    body?: string | null;
    payload_json?: Record<string, unknown> | null;
    created_at?: string | null;
  };
  const count = Number(inserted.rowCount ?? 0);
  const payloadJson = first.payload_json && typeof first.payload_json === "object"
    ? first.payload_json
    : null;
  const txHash = payloadJson?.txHash ? String(payloadJson.txHash) : null;
  const pushTitle = count === 1 ? String(first.title ?? "Account movement") : `${count} new account movements`;
  const pushBody = count === 1
    ? (first.body ? String(first.body) : "Open Cashbridge to review your latest activity.")
    : "Open Cashbridge to review your latest activity.";
  const pushUrl = txHash ? `/dashboard?tx=${encodeURIComponent(txHash)}` : "/dashboard";
  void sendUserPushNotificationBestEffort(userId, {
    title: pushTitle,
    body: pushBody,
    url: pushUrl,
    tag: "cashbridge-activity",
    data: {
      notificationId: Number(first.id ?? 0),
      txHash,
      createdAt: first.created_at ? String(first.created_at) : null,
    },
  }).catch(() => undefined);
}

export async function buildUserMePayload(
  userId: number,
  opts?: { forceBalanceRefresh?: boolean; waitForActivitySync?: boolean },
): Promise<MePayload> {
  const pool = getPool();

  const [userRow, navRows, latestSnapshot] = await Promise.all([
    pool.query(
      `SELECT u.id, u.phone, u.name, u.username, u.preferred_lang, u.role, u.bonus_usd,
              w.address AS wallet_address
       FROM users u
       LEFT JOIN LATERAL (
         SELECT address
         FROM wallets
         WHERE user_id = u.id
         ORDER BY id DESC
         LIMIT 1
       ) w ON true
       WHERE u.id = $1
       LIMIT 1`,
      [userId],
    ),
    pool.query(
      `SELECT nav_usd, nav_date
       FROM fund_nav
       WHERE fund='LYBI'
       ORDER BY nav_date DESC
       LIMIT 3`,
    ),
    pool.query(
      `SELECT lybi_balance, total_usd, nav_usd
       FROM user_balance_snapshots
       WHERE user_id = $1
       ORDER BY snapshot_date DESC
       LIMIT 1`,
      [userId],
    ),
  ]);

  const userDb = userRow.rows[0];
  if (!userDb) throw new Error("user_not_found");

  const user = {
    id: Number(userDb.id),
    phone: String(userDb.phone),
    name: userDb.name ? String(userDb.name) : null,
    username: userDb.username ? String(userDb.username) : null,
    preferred_lang: String(userDb.preferred_lang ?? "en"),
    role: String(userDb.role ?? "USER"),
    bonus_usd: toNumber(userDb.bonus_usd),
  };
  const wallet = userDb.wallet_address ? String(userDb.wallet_address) : null;
  const latestSnapshotRow = latestSnapshot.rows[0];

  let lybi = "0";
  let adaLovelace = BigInt(0);
  if (wallet) {
    try {
      const balances = await withTimeout(
        getAddressBalanceSnapshot(wallet, { forceRefresh: Boolean(opts?.forceBalanceRefresh) }),
        BALANCE_TIMEOUT_MS,
      );
      lybi = balances.lybiRaw.toString();
      adaLovelace = balances.adaLovelace;
    } catch {
      if (latestSnapshotRow) {
        const fallbackLybi = toNumber(latestSnapshotRow.lybi_balance);
        if (fallbackLybi > 0) {
          lybi = String(Math.round(fallbackLybi * Math.pow(10, LYBI_DECIMALS)));
        }
      }
    }
  }

  const navRowsData = navRows.rows;
  let latestNavRow = navRowsData[0];
  const yesterdayRow = navRowsData[1];
  const dayBeforeRow = navRowsData[2];
  if (!latestNavRow) {
    void ensureLatestNavIfMissing().catch(() => undefined);
    if (!latestNavRow) {
      const navFromSnapshot = latestSnapshotRow ? toNumber(latestSnapshotRow.nav_usd) : 0;
      if (navFromSnapshot > 0) {
        latestNavRow = {
          nav_usd: navFromSnapshot,
          nav_date: new Date().toISOString().slice(0, 10),
        };
      }
    }
  }
  const latestNav = latestNavRow ? toNumber(latestNavRow.nav_usd) : null;

  let apr: number | null = null;
  let growthDailyRate: number | null = null;
  let growthDate: string | null = null;
  const supportsTxHash = await hasUserActivityTxHashColumn();
  const estimatedApr = await getDailyEstimatedLybiApr().catch(() => null);
  if (estimatedApr && Number.isFinite(estimatedApr.aprAnnual)) {
    apr = Math.max(0, estimatedApr.aprAnnual);
    growthDailyRate = Math.max(0, estimatedApr.dailyRate);
    growthDate = toIsoDate(estimatedApr.asOf);
  } else if (yesterdayRow) {
    const y = toNumber(yesterdayRow.nav_usd);
    const dby = dayBeforeRow ? toNumber(dayBeforeRow.nav_usd) : 0;
    growthDate = toIsoDate(yesterdayRow?.nav_date);
    if (y > 0 && dby > 0) {
      const dailyPrev = y / dby - 1;
      if (dailyPrev > 0) {
        apr = dailyPrev * 365;
        growthDailyRate = dailyPrev;
      }
    } else if (latestNav && latestNav > 0 && y > 0) {
      const fallbackDaily = latestNav / y - 1;
      if (fallbackDaily > 0) {
        apr = fallbackDaily * 365;
        growthDailyRate = fallbackDaily;
      }
    }
  }

  const lybiAdjusted = Number(lybi) / Math.pow(10, LYBI_DECIMALS);
  const snapshotTotalUsd = latestSnapshotRow ? toNumber(latestSnapshotRow.total_usd) : 0;
  const bonusUsd = Number(user.bonus_usd ?? 0);
  const valueUsdFromNav = latestNav ? lybiAdjusted * latestNav : null;
  const fallbackValueFromSnapshot = snapshotTotalUsd > 0 ? Math.max(snapshotTotalUsd - bonusUsd, 0) : null;
  const valueUsd = valueUsdFromNav ?? fallbackValueFromSnapshot;
  const totalUsd = valueUsd !== null ? valueUsd + bonusUsd : bonusUsd;

  const activitySyncPromise = syncUserActivity({
    userId: Number(userId),
    wallet,
    hasTxHashColumn: supportsTxHash,
    lybiBalance: lybiAdjusted,
    totalUsd,
    latestNav,
    growthDailyRate,
    growthDate,
    forceMovementRefresh: Boolean(opts?.forceBalanceRefresh),
  }).catch(() => undefined);
  if (opts?.waitForActivitySync) {
    await activitySyncPromise;
  }

  const activityRows = supportsTxHash
    ? (await pool.query(
      `SELECT id, activity_type, amount_usd, amount_lybi, tx_hash, note, activity_date, created_at
       FROM user_activity
       WHERE user_id = $1
         AND activity_type <> 'FIRST_LYBI_DEPOSIT'
       ORDER BY activity_date DESC, created_at DESC
       LIMIT 40`,
      [userId],
    )).rows
    : (await pool.query(
      `SELECT id, activity_type, amount_usd, amount_lybi, note, activity_date, created_at
       FROM user_activity
       WHERE user_id = $1
         AND activity_type <> 'FIRST_LYBI_DEPOSIT'
       ORDER BY activity_date DESC, created_at DESC
       LIMIT 40`,
      [userId],
    )).rows;

  await syncUserNotificationsFromActivity(Number(userId)).catch(() => undefined);

  const [notificationRows, notificationsUnreadRow] = await Promise.all([
    pool.query(
      `SELECT id, kind, title, body, payload_json, read_at, created_at
       FROM user_notifications
       WHERE user_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 12`,
      [userId],
    ).catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
    pool.query(
      `SELECT COUNT(*)::int AS count
       FROM user_notifications
       WHERE user_id = $1
         AND read_at IS NULL`,
      [userId],
    ).catch(() => ({ rows: [{ count: 0 }] })),
  ]);

  return {
    user,
    wallet,
    lybi,
    adaLovelace: adaLovelace.toString(),
    ada: Number(adaLovelace) / 1_000_000,
    nav: latestNavRow
      ? { navUsd: latestNav, date: String(latestNavRow.nav_date).slice(0, 10) }
      : null,
    valueUsd,
    bonusUsd,
    totalUsd,
    apr,
    growthDailyRate,
    notificationsUnread: Math.max(0, Number(notificationsUnreadRow.rows[0]?.count ?? 0)),
    notifications: notificationRows.rows.map((row) => {
      const payload = row.payload_json && typeof row.payload_json === "object"
        ? row.payload_json as Record<string, unknown>
        : null;
      return {
        id: Number(row.id),
        kind: String(row.kind ?? "ACTIVITY"),
        title: String(row.title ?? "Account movement"),
        body: row.body ? String(row.body) : null,
        readAt: row.read_at ? String(row.read_at) : null,
        createdAt: row.created_at ? String(row.created_at) : null,
        payload: payload ? {
          activityId: payload.activityId == null ? null : Number(payload.activityId),
          activityType: payload.activityType == null ? null : String(payload.activityType),
          amountUsd: payload.amountUsd == null ? null : toNumber(payload.amountUsd),
          amountLybi: payload.amountLybi == null ? null : toNumber(payload.amountLybi),
          txHash: payload.txHash == null ? null : String(payload.txHash),
          activityDate: payload.activityDate == null ? null : toIsoDate(payload.activityDate),
        } : null,
      };
    }),
    activity: activityRows.map((row) => ({
      id: Number(row.id),
      type: String(row.activity_type),
      amountUsd: toNumber(row.amount_usd),
      amountLybi:
        row.amount_lybi === null || row.amount_lybi === undefined ? null : toNumber(row.amount_lybi),
      txHash: row.tx_hash ? String(row.tx_hash) : null,
      note: row.note ? String(row.note) : null,
      date: toIsoDate(row.activity_date),
      createdAt: row.created_at ? String(row.created_at) : null,
    })),
  };
}
