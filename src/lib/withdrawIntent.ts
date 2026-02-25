import { getPool } from "./db";

const WITHDRAW_INTENT_TTL_SECONDS = 60 * 10;

export type WithdrawIntent = {
  intentId: string;
  userId: number;
  walletAddress: string;
  toAddress: string;
  amountRaw: string;
  network: string;
  expiresAt: string;
  consumedAt: string | null;
  submittedTxHash: string | null;
};

function toIntent(row: Record<string, unknown>): WithdrawIntent {
  return {
    intentId: String(row.intent_id ?? ""),
    userId: Number(row.user_id ?? 0),
    walletAddress: String(row.wallet_address ?? ""),
    toAddress: String(row.to_address ?? ""),
    amountRaw: String(row.amount_raw ?? ""),
    network: String(row.network ?? ""),
    expiresAt: row.expires_at ? new Date(String(row.expires_at)).toISOString() : new Date().toISOString(),
    consumedAt: row.consumed_at ? new Date(String(row.consumed_at)).toISOString() : null,
    submittedTxHash: row.submitted_tx_hash ? String(row.submitted_tx_hash) : null,
  };
}

export async function createWithdrawIntent(input: {
  userId: number;
  walletAddress: string;
  toAddress: string;
  amountRaw: string;
  network: string;
}): Promise<string> {
  const pool = getPool();
  const intentId = crypto.randomUUID();
  await pool.query(
    `INSERT INTO withdraw_intents (
      intent_id, user_id, wallet_address, to_address, amount_raw, network, expires_at, created_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, now() + ($7 || ' seconds')::interval, now())`,
    [
      intentId,
      input.userId,
      String(input.walletAddress ?? "").trim(),
      String(input.toAddress ?? "").trim(),
      String(input.amountRaw ?? "").trim(),
      String(input.network ?? "").trim(),
      WITHDRAW_INTENT_TTL_SECONDS,
    ],
  );
  await pool.query(
    `DELETE FROM withdraw_intents
     WHERE expires_at < now() - interval '1 day'`,
  ).catch(() => undefined);
  return intentId;
}

export async function consumeWithdrawIntent(input: {
  intentId: string;
  userId: number;
  walletAddress: string;
  toAddress: string;
  amountRaw: string;
  network: string;
}): Promise<WithdrawIntent | null> {
  const pool = getPool();
  const row = (await pool.query(
    `UPDATE withdraw_intents
     SET consumed_at = now()
     WHERE intent_id = $1
       AND user_id = $2
       AND wallet_address = $3
       AND to_address = $4
       AND amount_raw = $5
       AND network = $6
       AND consumed_at IS NULL
       AND expires_at > now()
     RETURNING *`,
    [
      String(input.intentId ?? "").trim(),
      input.userId,
      String(input.walletAddress ?? "").trim(),
      String(input.toAddress ?? "").trim(),
      String(input.amountRaw ?? "").trim(),
      String(input.network ?? "").trim(),
    ],
  )).rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return toIntent(row);
}

export async function readWithdrawIntent(input: {
  intentId: string;
  userId: number;
}): Promise<WithdrawIntent | null> {
  const pool = getPool();
  const row = (await pool.query(
    `SELECT *
     FROM withdraw_intents
     WHERE intent_id = $1
       AND user_id = $2
     LIMIT 1`,
    [
      String(input.intentId ?? "").trim(),
      Number(input.userId),
    ],
  )).rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return toIntent(row);
}

export async function markWithdrawIntentSubmitted(intentId: string, txHash: string): Promise<void> {
  const pool = getPool();
  await pool.query(
    `UPDATE withdraw_intents
     SET submitted_tx_hash = $2
     WHERE intent_id = $1`,
    [String(intentId ?? "").trim(), String(txHash ?? "").trim()],
  );
}
