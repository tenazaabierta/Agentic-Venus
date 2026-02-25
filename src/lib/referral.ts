import { getPool } from "./db";
import { calcReferralBonusUsd, getDailyLybiFeeSnapshot } from "./lybiFee";
import { getAddressBalanceSnapshot } from "./blockfrost";

const LYBI_DECIMALS = 6;
const MAX_REFERRAL_CHAIN_REFRESH = 3;

export type ReferralChildNode = {
  id: number;
  name: string | null;
  username: string | null;
  createdAt: string | null;
  walletAddress: string | null;
  depositedLybi: number;
  depositedUsd: number;
  referralFeeAnnualUsd: number;
  alias: string | null;
  isAmbassador: boolean;
};

export type ReferralNode = {
  id: number;
  name: string | null;
  username: string | null;
  createdAt: string | null;
  walletAddress: string | null;
  depositedLybi: number;
  depositedUsd: number;
  referralFeeAnnualUsd: number;
  alias: string | null;
  isAmbassador: boolean;
  children: ReferralChildNode[];
};

export type ReferralPayload = {
  referralCode: string;
  bonusUsd: number;
  registerUrl: string;
  referralFeeAnnualUsd: number;
  tree: ReferralNode[];
};

type ReferralRow = {
  id: unknown;
  referred_by: unknown;
  name: unknown;
  username: unknown;
  created_at: unknown;
  wallet_address: unknown;
  lybi_balance: unknown;
  total_usd: unknown;
  bonus_usd: unknown;
  is_ambassador: unknown;
};

function toIsoString(value: unknown): string | null {
  if (!value) return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function toNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function toNonNegative(value: unknown): number {
  return Math.max(toNumber(value), 0);
}

function deriveDepositedUsd(row: ReferralRow): number {
  const totalUsd = toNonNegative(row.total_usd);
  const bonusUsd = toNonNegative(row.bonus_usd);
  const net = totalUsd - bonusUsd;
  if (Number.isFinite(net) && net >= 0) return net;
  return totalUsd;
}

function toNodeBase(
  row: ReferralRow,
  lybiFeeAnnualRate: number,
  aliasByUserId: Map<number, string>,
): Omit<ReferralNode, "children"> {
  const id = Number(row.id);
  const depositedUsd = deriveDepositedUsd(row);
  return {
    id,
    name: row.name ? String(row.name) : null,
    username: row.username ? String(row.username) : null,
    createdAt: toIsoString(row.created_at),
    walletAddress: row.wallet_address ? String(row.wallet_address) : null,
    depositedLybi: toNonNegative(row.lybi_balance),
    depositedUsd,
    referralFeeAnnualUsd: calcReferralBonusUsd(depositedUsd, lybiFeeAnnualRate),
    alias: aliasByUserId.get(id) ?? null,
    isAmbassador: Boolean(row.is_ambassador),
  };
}

function uniqPositiveIntegers(values: number[]): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (const value of values) {
    if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(value)) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

async function getRowsByParents(parentIds: number[]): Promise<ReferralRow[]> {
  const safeParents = parentIds.filter((id) => Number.isFinite(id) && id > 0);
  if (!safeParents.length) return [];
  const pool = getPool();
  return (await pool.query(
    `SELECT
       u.id,
       u.referred_by,
       u.name,
       u.username,
       u.created_at,
       u.is_ambassador,
       u.bonus_usd,
       w.address AS wallet_address,
       s.lybi_balance,
       s.total_usd
     FROM users u
     LEFT JOIN LATERAL (
       SELECT address
       FROM wallets
       WHERE user_id = u.id
       ORDER BY id DESC
       LIMIT 1
     ) w ON true
     LEFT JOIN LATERAL (
       SELECT lybi_balance, total_usd
       FROM user_balance_snapshots
       WHERE user_id = u.id
       ORDER BY snapshot_date DESC
       LIMIT 1
     ) s ON true
     WHERE u.referred_by = ANY($1::bigint[])
     ORDER BY u.created_at DESC
     LIMIT 1000`,
    [safeParents],
  )).rows as ReferralRow[];
}

async function readLatestNavUsd(): Promise<number> {
  const pool = getPool();
  const row = (await pool.query(
    `SELECT nav_usd
     FROM fund_nav
     WHERE fund = 'LYBI'
     ORDER BY nav_date DESC
     LIMIT 1`,
  )).rows[0];
  return toNonNegative(row?.nav_usd);
}

function shouldRefreshFromChain(row: ReferralRow): boolean {
  const wallet = String(row.wallet_address ?? "").trim();
  if (!wallet) return false;
  const lybi = toNonNegative(row.lybi_balance);
  return lybi <= 0;
}

async function persistHydratedSnapshots(
  entries: Array<{ userId: number; lybi: number; totalUsd: number; navUsd: number }>,
): Promise<void> {
  if (!entries.length) return;
  const pool = getPool();
  const snapshotDate = new Date().toISOString().slice(0, 10);
  await Promise.all(entries.map(async (entry) => {
    await pool.query(
      `INSERT INTO user_balance_snapshots
         (user_id, snapshot_date, lybi_balance, total_usd, nav_usd, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (user_id, snapshot_date)
       DO UPDATE
       SET lybi_balance = EXCLUDED.lybi_balance,
           total_usd = EXCLUDED.total_usd,
           nav_usd = EXCLUDED.nav_usd,
           updated_at = now()`,
      [entry.userId, snapshotDate, entry.lybi, entry.totalUsd, entry.navUsd],
    );
  }));
}

async function hydrateRowsFromChainIfMissing(rows: ReferralRow[]): Promise<ReferralRow[]> {
  if (!rows.length) return rows;
  const candidates = rows
    .map((row, idx) => ({ row, idx }))
    .filter(({ row }) => shouldRefreshFromChain(row))
    .slice(0, MAX_REFERRAL_CHAIN_REFRESH);
  if (!candidates.length) return rows;

  const latestNavUsd = await readLatestNavUsd().catch(() => 0);
  const nextRows = [...rows];
  const hydratedForPersistence: Array<{ userId: number; lybi: number; totalUsd: number; navUsd: number }> = [];
  await Promise.all(candidates.map(async ({ row, idx }) => {
    try {
      const address = String(row.wallet_address ?? "").trim();
      const snapshot = await getAddressBalanceSnapshot(address, { forceRefresh: true });
      const lybi = Number(snapshot.lybiRaw) / Math.pow(10, LYBI_DECIMALS);
      if (!Number.isFinite(lybi) || lybi < 0) return;
      const bonusUsd = toNonNegative(row.bonus_usd);
      const depositedUsd = latestNavUsd > 0 ? lybi * latestNavUsd : 0;
      const totalUsd = depositedUsd + bonusUsd;
      const userId = Number(row.id);
      nextRows[idx] = {
        ...row,
        lybi_balance: lybi,
        total_usd: totalUsd,
      };
      if (Number.isFinite(userId) && userId > 0) {
        hydratedForPersistence.push({
          userId,
          lybi,
          totalUsd,
          navUsd: latestNavUsd > 0 ? latestNavUsd : 0,
        });
      }
    } catch {
      // Keep DB snapshot when chain refresh fails.
    }
  }));
  await persistHydratedSnapshots(hydratedForPersistence).catch(() => undefined);
  return nextRows;
}

export async function getReferralPayload(userId: number, origin: string): Promise<ReferralPayload | null> {
  const pool = getPool();
  let row = (await pool.query(
    `SELECT
       u.id,
       u.referral_code,
       u.bonus_usd,
       (
         SELECT w.address
         FROM wallets w
         WHERE w.user_id = u.id
         ORDER BY w.id DESC
         LIMIT 1
       ) AS wallet_address
     FROM users u
     WHERE u.id = $1
     LIMIT 1`,
    [userId],
  )).rows[0];
  if (!row) return null;

  if (!row.referral_code) {
    const generated = `CB${row.id}`;
    await pool.query(`UPDATE users SET referral_code = $1 WHERE id = $2`, [generated, row.id]);
    row = { ...row, referral_code: generated };
  }

  const walletCode = String(row.wallet_address ?? "").trim();
  const referralCode = walletCode || String(row.referral_code ?? "").trim();
  if (!referralCode) return null;

  let [lybiFeeSnapshot, directRows] = await Promise.all([
    getDailyLybiFeeSnapshot().catch(() => null),
    getRowsByParents([userId]),
  ]);
  directRows = await hydrateRowsFromChainIfMissing(directRows).catch(() => directRows);
  const lybiFeeAnnualRate = Math.max(0, Number(lybiFeeSnapshot?.annualRate ?? 0));
  const directIds = directRows.map((r) => Number(r.id)).filter((v) => Number.isFinite(v) && v > 0);
  let secondLevelRows = await getRowsByParents(directIds);
  secondLevelRows = await hydrateRowsFromChainIfMissing(secondLevelRows).catch(() => secondLevelRows);

  const aliasByUserId = new Map<number, string>();
  const allReferredIds = uniqPositiveIntegers([
    ...directIds,
    ...secondLevelRows.map((r) => Number(r.id)),
  ]);
  const aliasRows = allReferredIds.length
    ? (await pool.query(
      `SELECT referred_user_id, alias
       FROM user_referral_aliases
       WHERE owner_user_id = $1
         AND referred_user_id = ANY($2::bigint[])`,
      [userId, allReferredIds],
    )).rows as Array<{ referred_user_id: unknown; alias: unknown }>
    : [];
  for (const rowAlias of aliasRows) {
    const referredId = Number(rowAlias.referred_user_id);
    if (!Number.isFinite(referredId) || referredId <= 0) continue;
    const alias = String(rowAlias.alias ?? "").trim();
    if (!alias) continue;
    aliasByUserId.set(referredId, alias);
  }

  const byParent = new Map<number, ReferralChildNode[]>();
  for (const child of secondLevelRows) {
    const parentId = Number(child.referred_by);
    if (!Number.isFinite(parentId) || parentId <= 0) continue;
    const item: ReferralChildNode = toNodeBase(child, lybiFeeAnnualRate, aliasByUserId);
    const current = byParent.get(parentId) ?? [];
    current.push(item);
    byParent.set(parentId, current);
  }

  const tree: ReferralNode[] = directRows.map((rowDirect) => {
    const base = toNodeBase(rowDirect, lybiFeeAnnualRate, aliasByUserId);
    return {
      ...base,
      children: byParent.get(base.id) ?? [],
    };
  });

  const referralFeeAnnualUsd = tree.reduce((sum, node) => (
    sum + node.referralFeeAnnualUsd
  ), 0);

  return {
    referralCode,
    bonusUsd: Number(row.bonus_usd ?? 0),
    registerUrl: `${origin}/login?ref=${encodeURIComponent(referralCode)}`,
    referralFeeAnnualUsd,
    tree,
  };
}

export async function getReferralTreesForOwners(ownerIdsInput: number[]): Promise<Map<number, ReferralNode[]>> {
  const ownerIds = uniqPositiveIntegers(ownerIdsInput);
  const out = new Map<number, ReferralNode[]>();
  for (const ownerId of ownerIds) out.set(ownerId, []);
  if (!ownerIds.length) return out;

  const pool = getPool();
  const [lybiFeeSnapshot, directRows] = await Promise.all([
    getDailyLybiFeeSnapshot().catch(() => null),
    getRowsByParents(ownerIds),
  ]);
  const lybiFeeAnnualRate = Math.max(0, Number(lybiFeeSnapshot?.annualRate ?? 0));
  const directIds = uniqPositiveIntegers(directRows.map((r) => Number(r.id)));
  const secondLevelRows = await getRowsByParents(directIds);
  const allReferredIds = uniqPositiveIntegers([
    ...directIds,
    ...secondLevelRows.map((row) => Number(row.id)),
  ]);

  const aliasByOwnerAndUser = new Map<string, string>();
  if (allReferredIds.length) {
    const aliasRows = (await pool.query(
      `SELECT owner_user_id, referred_user_id, alias
       FROM user_referral_aliases
       WHERE owner_user_id = ANY($1::bigint[])
         AND referred_user_id = ANY($2::bigint[])`,
      [ownerIds, allReferredIds],
    )).rows as Array<{ owner_user_id: unknown; referred_user_id: unknown; alias: unknown }>;
    for (const aliasRow of aliasRows) {
      const owner = Number(aliasRow.owner_user_id);
      const referred = Number(aliasRow.referred_user_id);
      if (!Number.isFinite(owner) || owner <= 0 || !Number.isFinite(referred) || referred <= 0) continue;
      const alias = String(aliasRow.alias ?? "").trim();
      if (!alias) continue;
      aliasByOwnerAndUser.set(`${owner}:${referred}`, alias);
    }
  }

  const secondByParent = new Map<number, ReferralRow[]>();
  for (const row of secondLevelRows) {
    const parentId = Number(row.referred_by);
    if (!Number.isFinite(parentId) || parentId <= 0) continue;
    const list = secondByParent.get(parentId) ?? [];
    list.push(row);
    secondByParent.set(parentId, list);
  }

  const directByOwner = new Map<number, ReferralRow[]>();
  for (const row of directRows) {
    const ownerId = Number(row.referred_by);
    if (!Number.isFinite(ownerId) || ownerId <= 0) continue;
    const list = directByOwner.get(ownerId) ?? [];
    list.push(row);
    directByOwner.set(ownerId, list);
  }

  for (const ownerId of ownerIds) {
    const directForOwner = directByOwner.get(ownerId) ?? [];
    const tree = directForOwner.map((directRow) => {
      const aliasByUser = new Map<number, string>();
      const directId = Number(directRow.id);
      const directAlias = aliasByOwnerAndUser.get(`${ownerId}:${directId}`);
      if (directAlias) aliasByUser.set(directId, directAlias);
      const childRows = secondByParent.get(directId) ?? [];
      for (const childRow of childRows) {
        const childId = Number(childRow.id);
        const childAlias = aliasByOwnerAndUser.get(`${ownerId}:${childId}`);
        if (childAlias) aliasByUser.set(childId, childAlias);
      }
      const base = toNodeBase(directRow, lybiFeeAnnualRate, aliasByUser);
      const children = childRows.map((childRow) => toNodeBase(childRow, lybiFeeAnnualRate, aliasByUser));
      return { ...base, children };
    });
    out.set(ownerId, tree);
  }

  return out;
}
