import { getPool } from "./db";
import { buildUserMePayload } from "./userDashboard";

const CURSOR_META_KEY = "activity_sync_cron_cursor_v1";
const STATUS_META_KEY = "activity_sync_cron_status_v1";
const DEFAULT_BATCH_SIZE = 6;
const MAX_BATCH_SIZE = 20;
const CONCURRENCY = 2;
const USER_SYNC_TIMEOUT_MS = 12_000;

type SyncBatchOptions = {
  batchSize?: number;
  forceBalanceRefresh?: boolean;
};

type SyncBatchResult = {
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
};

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

async function getCursor(): Promise<number> {
  const pool = getPool();
  const row = (await pool.query(
    `SELECT meta_value
     FROM schema_meta
     WHERE meta_key = $1
     LIMIT 1`,
    [CURSOR_META_KEY],
  )).rows[0];
  const value = Number(row?.meta_value ?? 0);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

async function setCursor(nextCursor: number): Promise<void> {
  const pool = getPool();
  await pool.query(
    `INSERT INTO schema_meta (meta_key, meta_value)
     VALUES ($1, $2)
     ON CONFLICT (meta_key)
     DO UPDATE SET meta_value = EXCLUDED.meta_value, updated_at = now()`,
    [CURSOR_META_KEY, String(Math.max(0, Math.floor(nextCursor)))],
  );
}

async function setStatus(status: SyncBatchResult): Promise<void> {
  const pool = getPool();
  await pool.query(
    `INSERT INTO schema_meta (meta_key, meta_value)
     VALUES ($1, $2)
     ON CONFLICT (meta_key)
     DO UPDATE SET meta_value = EXCLUDED.meta_value, updated_at = now()`,
    [STATUS_META_KEY, JSON.stringify(status)],
  ).catch(() => undefined);
}

async function fetchBatchAfterCursor(cursor: number, limit: number): Promise<Array<{ userId: number }>> {
  const pool = getPool();
  const rows = (await pool.query(
    `SELECT u.id AS user_id
     FROM users u
     JOIN LATERAL (
       SELECT address
       FROM wallets w
       WHERE w.user_id = u.id
       ORDER BY w.id DESC
       LIMIT 1
     ) lw ON true
     WHERE lw.address IS NOT NULL
       AND u.id > $1
     ORDER BY u.id ASC
     LIMIT $2`,
    [cursor, limit],
  )).rows;
  return rows.map((r) => ({ userId: Number(r.user_id) })).filter((r) => r.userId > 0);
}

async function runLimited<T>(items: number[], worker: (id: number) => Promise<T>): Promise<Array<PromiseSettledResult<T>>> {
  const results: Array<PromiseSettledResult<T>> = new Array(items.length);
  let next = 0;
  async function loop() {
    while (true) {
      const idx = next;
      next += 1;
      if (idx >= items.length) return;
      try {
        const value = await worker(items[idx]);
        results[idx] = { status: "fulfilled", value };
      } catch (reason) {
        results[idx] = { status: "rejected", reason };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, () => loop()));
  return results;
}

export async function runActivitySyncCronBatch(opts?: SyncBatchOptions): Promise<SyncBatchResult> {
  const startedAt = new Date().toISOString();
  const batchSize = Math.max(1, Math.min(MAX_BATCH_SIZE, Math.floor(Number(opts?.batchSize) || DEFAULT_BATCH_SIZE)));
  const forceBalanceRefresh = Boolean(opts?.forceBalanceRefresh ?? true);

  const previousCursor = await getCursor().catch(() => 0);
  let wrapped = false;
  let batch = await fetchBatchAfterCursor(previousCursor, batchSize).catch(() => []);
  if (!batch.length && previousCursor > 0) {
    wrapped = true;
    batch = await fetchBatchAfterCursor(0, batchSize).catch(() => []);
  }

  const userIds = batch.map((b) => b.userId).filter((n) => Number.isFinite(n) && n > 0);
  const failedUsers: Array<{ userId: number; error: string }> = [];
  let success = 0;

  const settled = await runLimited(userIds, async (uid) => {
    await withTimeout(
      buildUserMePayload(uid, {
        forceBalanceRefresh,
        waitForActivitySync: true,
      }),
      USER_SYNC_TIMEOUT_MS,
    );
    return true;
  });

  settled.forEach((row, idx) => {
    const uid = userIds[idx] ?? 0;
    if (row.status === "fulfilled") {
      success += 1;
      return;
    }
    const message = row.reason instanceof Error ? row.reason.message : String(row.reason ?? "sync_failed");
    failedUsers.push({ userId: uid, error: message.slice(0, 200) });
  });

  const nextCursor = userIds.length ? Math.max(...userIds) : (wrapped ? 0 : previousCursor);
  await setCursor(nextCursor).catch(() => undefined);

  const result: SyncBatchResult = {
    ok: true,
    processed: userIds.length,
    success,
    failed: failedUsers.length,
    wrapped,
    batchSize,
    startedAt,
    finishedAt: new Date().toISOString(),
    nextCursor,
    failedUsers,
  };
  await setStatus(result);
  return result;
}

export async function getActivitySyncCronStatus(): Promise<SyncBatchResult | null> {
  const pool = getPool();
  const row = (await pool.query(
    `SELECT meta_value
     FROM schema_meta
     WHERE meta_key = $1
     LIMIT 1`,
    [STATUS_META_KEY],
  )).rows[0];
  const raw = String(row?.meta_value ?? "").trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SyncBatchResult> | null;
    if (!parsed || typeof parsed !== "object") return null;
    const failedUsers = Array.isArray(parsed.failedUsers)
      ? parsed.failedUsers
        .map((f) => ({
          userId: Number((f as { userId?: unknown })?.userId ?? 0),
          error: String((f as { error?: unknown })?.error ?? "unknown_error"),
        }))
        .filter((f) => Number.isFinite(f.userId) && f.userId > 0)
      : [];
    return {
      ok: Boolean(parsed.ok ?? true),
      processed: Number.isFinite(Number(parsed.processed)) ? Number(parsed.processed) : 0,
      success: Number.isFinite(Number(parsed.success)) ? Number(parsed.success) : 0,
      failed: Number.isFinite(Number(parsed.failed)) ? Number(parsed.failed) : failedUsers.length,
      wrapped: Boolean(parsed.wrapped ?? false),
      batchSize: Number.isFinite(Number(parsed.batchSize)) ? Number(parsed.batchSize) : DEFAULT_BATCH_SIZE,
      startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
      finishedAt: typeof parsed.finishedAt === "string" ? parsed.finishedAt : "",
      nextCursor: Number.isFinite(Number(parsed.nextCursor)) ? Number(parsed.nextCursor) : 0,
      failedUsers,
    };
  } catch {
    return null;
  }
}
