import { ensureSchema, getPool } from "./db";

function todayIsoUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function normalizePayload<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }
  return value as T;
}

export async function getDailyCache<T>(cacheKey: string): Promise<T | null> {
  await ensureSchema();
  const pool = getPool();
  const today = todayIsoUtc();
  const row = (await pool.query(
    `SELECT payload_json
     FROM daily_cache
     WHERE cache_key = $1 AND cache_date = $2
     LIMIT 1`,
    [cacheKey, today],
  )).rows[0];
  return normalizePayload<T>(row?.payload_json);
}

export async function getLatestCache<T>(cacheKey: string): Promise<{ date: string; payload: T } | null> {
  await ensureSchema();
  const pool = getPool();
  const row = (await pool.query(
    `SELECT cache_date, payload_json
     FROM daily_cache
     WHERE cache_key = $1
     ORDER BY cache_date DESC
     LIMIT 1`,
    [cacheKey],
  )).rows[0];
  if (!row) return null;
  const payload = normalizePayload<T>(row.payload_json);
  if (payload === null) return null;
  return {
    date: String(row.cache_date).slice(0, 10),
    payload,
  };
}

export async function setDailyCache<T>(cacheKey: string, payload: T): Promise<void> {
  await ensureSchema();
  const pool = getPool();
  const today = todayIsoUtc();
  await pool.query(
    `INSERT INTO daily_cache (cache_key, cache_date, payload_json)
     VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (cache_key, cache_date)
     DO UPDATE SET payload_json = EXCLUDED.payload_json, updated_at = now()`,
    [cacheKey, today, JSON.stringify(payload)],
  );
}
