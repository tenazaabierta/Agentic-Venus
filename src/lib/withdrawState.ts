import { getPool } from "./db";
import { getEnv } from "./env";

const BLOCKFROST_TIMEOUT_MS = 8000;
const DEFAULT_CONFIRMATION_DEPTH = 3;
const STALE_SUBMISSION_MINUTES = 120;
const RECONCILE_MIN_INTERVAL_MS = 15_000;

declare global {
  // eslint-disable-next-line no-var
  var __cashbridge_withdraw_reconcile_last_at: number | undefined;
}

export type WithdrawLifecycleStatus = "SUBMITTED" | "CONFIRMED" | "FAILED";

type WithdrawTxRow = {
  intent_id?: string | null;
  user_id?: number | string;
  wallet_address?: string | null;
  to_address?: string | null;
  amount_raw?: string | null;
  network?: string | null;
  tx_hash?: string | null;
  status?: string | null;
  confirmations?: number | string | null;
  block_height?: number | string | null;
  block_hash?: string | null;
  submitted_at?: string | Date | null;
  confirmed_at?: string | Date | null;
  last_checked_at?: string | Date | null;
  last_error?: string | null;
};

type BlockfrostTxResponse = {
  block?: string;
  block_height?: number;
  hash?: string;
};

export type WithdrawReconcileResult = {
  txHash: string;
  status: WithdrawLifecycleStatus;
  confirmations: number;
  lastError: string | null;
};

function normalizeStatus(raw: unknown): WithdrawLifecycleStatus {
  const upper = String(raw ?? "").toUpperCase();
  if (upper === "CONFIRMED") return "CONFIRMED";
  if (upper === "FAILED") return "FAILED";
  return "SUBMITTED";
}

function normalizeHash(raw: unknown): string {
  return String(raw ?? "").trim().toLowerCase();
}

function parseConfirmationDepth(input: unknown): number {
  const n = Math.floor(Number(input));
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_CONFIRMATION_DEPTH;
}

function parseInteger(input: unknown): number {
  const n = Number(input);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.floor(n));
}

function parseTimestampMs(raw: unknown): number {
  const parsed = Date.parse(String(raw ?? ""));
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function parseRawLybiToFloat(raw: string, decimals = 6): number {
  try {
    const amount = BigInt(String(raw ?? "0"));
    const denom = 10 ** decimals;
    return Number(amount) / denom;
  } catch {
    return 0;
  }
}

export function computeConfirmations(latestBlockHeight: number, txBlockHeight: number): number {
  const latest = parseInteger(latestBlockHeight);
  const txHeight = parseInteger(txBlockHeight);
  if (latest <= 0 || txHeight <= 0 || latest < txHeight) return 0;
  return latest - txHeight + 1;
}

async function fetchBlockfrost(path: string): Promise<Response> {
  const env = getEnv();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), BLOCKFROST_TIMEOUT_MS);
  try {
    return await fetch(`${env.BLOCKFROST_BASE_URL}${path}`, {
      method: "GET",
      cache: "no-store",
      headers: { project_id: env.BLOCKFROST_PROJECT_ID },
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function readLatestBlockHeight(): Promise<number | null> {
  const res = await fetchBlockfrost("/blocks/latest");
  if (!res.ok) return null;
  const body = await res.json().catch(() => null) as { height?: number; block_height?: number } | null;
  const height = parseInteger(body?.height ?? body?.block_height ?? 0);
  return height > 0 ? height : null;
}

async function readTxOnChain(txHash: string): Promise<{ found: boolean; payload: BlockfrostTxResponse | null; error: string | null }> {
  const res = await fetchBlockfrost(`/txs/${txHash}`);
  if (res.status === 404) {
    return { found: false, payload: null, error: null };
  }
  if (!res.ok) {
    return { found: false, payload: null, error: `tx_fetch_http_${res.status}` };
  }
  const body = await res.json().catch(() => null) as BlockfrostTxResponse | null;
  if (!body) {
    return { found: false, payload: null, error: "tx_fetch_invalid_payload" };
  }
  return { found: true, payload: body, error: null };
}

async function readWithdrawRow(txHash: string): Promise<WithdrawTxRow | null> {
  const pool = getPool();
  const row = (await pool.query(
    `SELECT *
     FROM withdraw_transactions
     WHERE tx_hash = $1
     LIMIT 1`,
    [normalizeHash(txHash)],
  )).rows[0] as WithdrawTxRow | undefined;
  return row ?? null;
}

async function updateWithdrawState(input: {
  txHash: string;
  status: WithdrawLifecycleStatus;
  confirmations: number;
  blockHeight: number | null;
  blockHash: string | null;
  lastError: string | null;
  firstSeen: boolean;
}): Promise<WithdrawTxRow | null> {
  const pool = getPool();
  const row = (await pool.query(
    `UPDATE withdraw_transactions
     SET status = $2,
         confirmations = $3,
         block_height = $4,
         block_hash = $5,
         first_seen_at = CASE
           WHEN $6::boolean THEN COALESCE(first_seen_at, now())
           ELSE first_seen_at
         END,
         confirmed_at = CASE
           WHEN $2 = 'CONFIRMED' THEN COALESCE(confirmed_at, now())
           ELSE confirmed_at
         END,
         last_checked_at = now(),
         last_error = $7,
         updated_at = now()
     WHERE tx_hash = $1
     RETURNING *`,
    [
      normalizeHash(input.txHash),
      input.status,
      parseInteger(input.confirmations),
      input.blockHeight ? parseInteger(input.blockHeight) : null,
      input.blockHash ? String(input.blockHash).trim() : null,
      input.firstSeen,
      input.lastError ? String(input.lastError).slice(0, 300) : null,
    ],
  )).rows[0] as WithdrawTxRow | undefined;
  return row ?? null;
}

async function writeConfirmedWithdrawalActivity(row: WithdrawTxRow): Promise<void> {
  const txHash = normalizeHash(row.tx_hash);
  if (!txHash) return;

  const userId = Number(row.user_id ?? 0);
  if (!Number.isFinite(userId) || userId <= 0) return;

  const amountRaw = String(row.amount_raw ?? "0");
  const amountLybi = parseRawLybiToFloat(amountRaw, 6);
  const pool = getPool();
  const navRow = (await pool.query(
    `SELECT nav_usd
     FROM fund_nav
     WHERE fund = 'LYBI'
     ORDER BY nav_date DESC
     LIMIT 1`,
  )).rows[0] as { nav_usd?: string | number } | undefined;
  const navUsd = Number(navRow?.nav_usd ?? 0);
  const amountUsd = Number.isFinite(navUsd) && navUsd > 0 ? amountLybi * navUsd : 0;
  const toAddress = String(row.to_address ?? "").trim();
  const referenceKey = `withdraw-${txHash}`;

  await pool.query(
    `INSERT INTO user_activity
       (user_id, activity_type, amount_usd, amount_lybi, tx_hash, note, activity_date, reference_key)
     VALUES ($1, 'WITHDRAWAL', $2, $3, $4, $5, CURRENT_DATE, $6)
     ON CONFLICT (user_id, reference_key) DO NOTHING`,
    [
      userId,
      Number.isFinite(amountUsd) ? amountUsd : 0,
      amountLybi,
      txHash,
      toAddress ? `User withdrawal to ${toAddress.slice(0, 20)}...` : "User withdrawal",
      referenceKey,
    ],
  );
}

export async function recordWithdrawSubmission(input: {
  intentId: string;
  userId: number;
  walletAddress: string;
  toAddress: string;
  amountRaw: string;
  network: string;
  txHash: string;
}): Promise<void> {
  const pool = getPool();
  const txHash = normalizeHash(input.txHash);
  await pool.query(
    `INSERT INTO withdraw_transactions (
       intent_id, user_id, wallet_address, to_address, amount_raw, network, tx_hash,
       status, confirmations, submitted_at, created_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'SUBMITTED', 0, now(), now(), now())
     ON CONFLICT (tx_hash)
     DO UPDATE SET
       intent_id = COALESCE(withdraw_transactions.intent_id, EXCLUDED.intent_id),
       user_id = EXCLUDED.user_id,
       wallet_address = EXCLUDED.wallet_address,
       to_address = EXCLUDED.to_address,
       amount_raw = EXCLUDED.amount_raw,
       network = EXCLUDED.network,
       status = CASE
         WHEN withdraw_transactions.status = 'CONFIRMED' THEN 'CONFIRMED'
         ELSE 'SUBMITTED'
       END,
       submitted_at = LEAST(withdraw_transactions.submitted_at, EXCLUDED.submitted_at),
       updated_at = now(),
       last_error = CASE
         WHEN withdraw_transactions.status = 'CONFIRMED' THEN withdraw_transactions.last_error
         ELSE NULL
       END`,
    [
      String(input.intentId ?? "").trim(),
      Number(input.userId),
      String(input.walletAddress ?? "").trim(),
      String(input.toAddress ?? "").trim(),
      String(input.amountRaw ?? "").trim(),
      String(input.network ?? "").trim(),
      txHash,
    ],
  );
}

export async function reconcileWithdrawByTxHash(
  txHashInput: string,
  opts?: { minConfirmations?: number },
): Promise<WithdrawReconcileResult | null> {
  const txHash = normalizeHash(txHashInput);
  if (!txHash) return null;
  const current = await readWithdrawRow(txHash);
  if (!current) return null;

  const minConfirmations = parseConfirmationDepth(
    opts?.minConfirmations ?? process.env.WITHDRAW_CONFIRMATIONS,
  );

  const [latestBlockHeight, txOnChain] = await Promise.all([
    readLatestBlockHeight().catch(() => null),
    readTxOnChain(txHash).catch(() => ({ found: false, payload: null, error: "tx_fetch_failed" })),
  ]);

  if (!txOnChain.found) {
    const submittedAtMs = parseTimestampMs(current.submitted_at ?? current.last_checked_at ?? Date.now());
    const ageMinutes = Math.max(0, (Date.now() - submittedAtMs) / (60 * 1000));
    const shouldFail = ageMinutes >= STALE_SUBMISSION_MINUTES;
    const updated = await updateWithdrawState({
      txHash,
      status: shouldFail ? "FAILED" : normalizeStatus(current.status),
      confirmations: parseInteger(current.confirmations),
      blockHeight: parseInteger(current.block_height) || null,
      blockHash: current.block_hash ? String(current.block_hash) : null,
      lastError: txOnChain.error ?? (shouldFail ? "tx_not_found_on_chain" : "tx_pending_or_not_indexed"),
      firstSeen: false,
    });
    const status = updated ? normalizeStatus(updated.status) : normalizeStatus(current.status);
    return {
      txHash,
      status,
      confirmations: parseInteger(updated?.confirmations ?? current.confirmations),
      lastError: updated?.last_error ? String(updated.last_error) : (txOnChain.error ?? null),
    };
  }

  const blockHeight = parseInteger(txOnChain.payload?.block_height ?? 0);
  const blockHash = txOnChain.payload?.block ? String(txOnChain.payload.block) : null;
  const confirmations = blockHeight > 0 && latestBlockHeight
    ? computeConfirmations(latestBlockHeight, blockHeight)
    : 0;
  const status: WithdrawLifecycleStatus = confirmations >= minConfirmations
    ? "CONFIRMED"
    : "SUBMITTED";

  const updated = await updateWithdrawState({
    txHash,
    status,
    confirmations,
    blockHeight: blockHeight > 0 ? blockHeight : null,
    blockHash,
    lastError: blockHeight > 0 ? null : "tx_pending_or_not_in_block",
    firstSeen: blockHeight > 0,
  });
  const result: WithdrawReconcileResult = {
    txHash,
    status: updated ? normalizeStatus(updated.status) : status,
    confirmations: parseInteger(updated?.confirmations ?? confirmations),
    lastError: updated?.last_error ? String(updated.last_error) : null,
  };

  if (result.status === "CONFIRMED" && updated) {
    await writeConfirmedWithdrawalActivity(updated).catch(() => undefined);
  }
  return result;
}

export async function reconcilePendingWithdraws(input?: {
  limit?: number;
  minConfirmations?: number;
}): Promise<{ checked: number; confirmed: number; failed: number }> {
  const limit = Math.max(1, Math.min(20, Math.floor(Number(input?.limit) || 5)));
  const pool = getPool();
  const rows = (await pool.query(
    `SELECT tx_hash
     FROM withdraw_transactions
     WHERE status = 'SUBMITTED'
       AND submitted_at > now() - interval '3 day'
       AND (
         last_checked_at IS NULL
         OR last_checked_at < now() - interval '20 seconds'
       )
     ORDER BY submitted_at ASC
     LIMIT $1`,
    [limit],
  )).rows as Array<{ tx_hash?: string }>;

  let checked = 0;
  let confirmed = 0;
  let failed = 0;
  for (const row of rows) {
    const txHash = normalizeHash(row.tx_hash);
    if (!txHash) continue;
    const result = await reconcileWithdrawByTxHash(txHash, {
      minConfirmations: input?.minConfirmations,
    }).catch(() => null);
    if (!result) continue;
    checked += 1;
    if (result.status === "CONFIRMED") confirmed += 1;
    if (result.status === "FAILED") failed += 1;
  }

  return { checked, confirmed, failed };
}

export async function reconcilePendingWithdrawsBestEffort(input?: {
  limit?: number;
  minIntervalMs?: number;
  minConfirmations?: number;
}): Promise<void> {
  const now = Date.now();
  const minIntervalMs = Math.max(1000, Math.floor(Number(input?.minIntervalMs) || RECONCILE_MIN_INTERVAL_MS));
  const last = globalThis.__cashbridge_withdraw_reconcile_last_at ?? 0;
  if (now - last < minIntervalMs) return;
  globalThis.__cashbridge_withdraw_reconcile_last_at = now;
  await reconcilePendingWithdraws({
    limit: input?.limit,
    minConfirmations: input?.minConfirmations,
  });
}
