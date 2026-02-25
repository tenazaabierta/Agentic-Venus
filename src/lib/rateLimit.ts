import { getPool } from "./db";

type Bucket = {
  count: number;
  windowStart: number;
};

type RateLimitOpts = {
  max: number;
  windowMs: number;
};

export type RateLimitResult = {
  allowed: boolean;
  retryAfterSec: number;
  limit: number;
  remaining: number;
  source: "memory" | "db";
};

/** Circuit-breaker state for the distributed DB rate limiter. */
type CircuitState = {
  consecutiveFailures: number;
  openUntil: number; // epoch ms — 0 means closed
};

declare global {
  // eslint-disable-next-line no-var
  var __cashbridge_rate_limits: Map<string, Bucket> | undefined;
  // eslint-disable-next-line no-var
  var __cashbridge_rate_limit_cleanup_at: number | undefined;
  // eslint-disable-next-line no-var
  var __cashbridge_rate_limit_circuit: CircuitState | undefined;
}

function getCircuit(): CircuitState {
  if (!globalThis.__cashbridge_rate_limit_circuit) {
    globalThis.__cashbridge_rate_limit_circuit = { consecutiveFailures: 0, openUntil: 0 };
  }
  return globalThis.__cashbridge_rate_limit_circuit;
}

/** How many consecutive DB errors before we open the circuit. */
const CIRCUIT_FAILURE_THRESHOLD = 3;
/** How long to keep the circuit open before trying DB again (ms). */
const CIRCUIT_OPEN_DURATION_MS = 60_000;

function getStore(): Map<string, Bucket> {
  if (!globalThis.__cashbridge_rate_limits) {
    globalThis.__cashbridge_rate_limits = new Map<string, Bucket>();
  }
  return globalThis.__cashbridge_rate_limits;
}

function normalizeRateLimitOpts(opts: RateLimitOpts): { max: number; windowMs: number } {
  return {
    max: Math.max(1, Math.floor(Number(opts.max) || 1)),
    windowMs: Math.max(1, Math.floor(Number(opts.windowMs) || 1)),
  };
}

function normalizeKey(input: string): string {
  const v = String(input ?? "").trim().toLowerCase();
  if (!v) return "anon";
  return v.slice(0, 256);
}

function consumeMemoryRateLimitInternal(
  key: string,
  opts: RateLimitOpts,
): RateLimitResult {
  const now = Date.now();
  const store = getStore();
  const { windowMs, max } = normalizeRateLimitOpts(opts);
  const safeKey = normalizeKey(key);
  const bucket = store.get(safeKey);

  if (!bucket || now - bucket.windowStart >= windowMs) {
    store.set(safeKey, { count: 1, windowStart: now });
    return { allowed: true, retryAfterSec: 0, limit: max, remaining: Math.max(0, max - 1), source: "memory" };
  }

  if (bucket.count >= max) {
    const retryAfterSec = Math.max(1, Math.ceil((bucket.windowStart + windowMs - now) / 1000));
    return { allowed: false, retryAfterSec, limit: max, remaining: 0, source: "memory" };
  }

  bucket.count += 1;
  store.set(safeKey, bucket);
  return { allowed: true, retryAfterSec: 0, limit: max, remaining: Math.max(0, max - bucket.count), source: "memory" };
}

export function consumeRateLimit(
  key: string,
  opts: RateLimitOpts,
): RateLimitResult {
  return consumeMemoryRateLimitInternal(key, opts);
}

function windowStartMs(nowMs: number, windowMs: number): number {
  return Math.floor(nowMs / windowMs) * windowMs;
}

async function maybeCleanupDistributedBuckets(): Promise<void> {
  const now = Date.now();
  const last = globalThis.__cashbridge_rate_limit_cleanup_at ?? 0;
  if (now - last < 5 * 60 * 1000) return;
  globalThis.__cashbridge_rate_limit_cleanup_at = now;
  const pool = getPool();
  await pool.query(
    `DELETE FROM rate_limit_buckets
     WHERE expires_at < now()`,
  ).catch(() => undefined);
}

async function consumeDistributedRateLimitStrict(
  key: string,
  opts: RateLimitOpts,
): Promise<RateLimitResult> {
  const { windowMs, max } = normalizeRateLimitOpts(opts);
  const safeKey = normalizeKey(key);
  const now = Date.now();
  const bucketStartMs = windowStartMs(now, windowMs);
  const retryAfterSec = Math.max(1, Math.ceil((bucketStartMs + windowMs - now) / 1000));

  const pool = getPool();
  const row = (await pool.query(
    `INSERT INTO rate_limit_buckets (
       rate_key, window_start, window_ms, hit_count, created_at, updated_at, expires_at
     )
     VALUES (
       $1,
       to_timestamp($2::double precision / 1000.0),
       $3,
       1,
       now(),
       now(),
       to_timestamp(($2::double precision + ($3::double precision * 2.0)) / 1000.0)
     )
     ON CONFLICT (rate_key, window_start)
     DO UPDATE SET
       hit_count = rate_limit_buckets.hit_count + 1,
       updated_at = now(),
       window_ms = EXCLUDED.window_ms,
       expires_at = GREATEST(
         rate_limit_buckets.expires_at,
         to_timestamp(($2::double precision + ($3::double precision * 2.0)) / 1000.0)
       )
     RETURNING hit_count`,
    [safeKey, bucketStartMs, windowMs],
  )).rows[0] as { hit_count?: number | string } | undefined;

  const rawCount = Number(row?.hit_count ?? 0);
  const count = Number.isFinite(rawCount) && rawCount > 0 ? rawCount : 1;
  const allowed = count <= max;
  await maybeCleanupDistributedBuckets();

  return {
    allowed,
    retryAfterSec: allowed ? 0 : retryAfterSec,
    limit: max,
    remaining: allowed ? Math.max(0, max - count) : 0,
    source: "db",
  };
}

export async function consumeRateLimitDistributed(
  key: string,
  opts: RateLimitOpts,
): Promise<RateLimitResult> {
  const circuit = getCircuit();
  const now = Date.now();

  // Circuit is open — skip DB and fail-open to memory immediately.
  if (circuit.openUntil > now) {
    return consumeMemoryRateLimitInternal(key, opts);
  }

  try {
    const result = await consumeDistributedRateLimitStrict(key, opts);
    // Successful DB call — reset consecutive failure counter.
    circuit.consecutiveFailures = 0;
    return result;
  } catch (err) {
    circuit.consecutiveFailures += 1;

    if (circuit.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
      circuit.openUntil = now + CIRCUIT_OPEN_DURATION_MS;
      console.warn(
        `[rateLimit] DB unavailable after ${circuit.consecutiveFailures} consecutive failures — ` +
        `circuit open for ${CIRCUIT_OPEN_DURATION_MS / 1000}s. ` +
        `Falling back to in-process memory limiter (NOT distributed). ` +
        `Error: ${err instanceof Error ? err.message : String(err)}`,
      );
    } else {
      console.warn(
        `[rateLimit] DB rate-limit failed (attempt ${circuit.consecutiveFailures}/${CIRCUIT_FAILURE_THRESHOLD}) — ` +
        `falling back to memory limiter. ` +
        `Error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return consumeMemoryRateLimitInternal(key, opts);
  }
}

const IPV4_REGEX = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_REGEX = /^[0-9a-f:]+$/i;

function sanitizeForwardedToken(value: string): string {
  let token = value.trim().replace(/^for=/i, "").replace(/^"|"$/g, "");
  if (!token) return "";
  if (token.startsWith("[")) {
    const end = token.indexOf("]");
    if (end > 0) token = token.slice(1, end);
  } else if (token.includes(":") && token.includes(".")) {
    // IPv4 with port, e.g. 203.0.113.10:443
    token = token.split(":")[0] ?? token;
  }
  return token.trim().toLowerCase();
}

function isValidIp(value: string): boolean {
  if (!value || value.length > 128) return false;
  if (IPV4_REGEX.test(value)) {
    const octets = value.split(".").map((x) => Number(x));
    return octets.length === 4 && octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
  }
  if (value.includes(":") && IPV6_REGEX.test(value)) return true;
  return false;
}

function pickRightMost(header: string | null): string | null {
  if (!header) return null;
  const candidates = header.split(",").map(sanitizeForwardedToken).filter(Boolean);
  if (candidates.length <= 0) return null;
  return candidates[candidates.length - 1] ?? null;
}

export function getClientIp(req: Request): string {
  const candidates = [
    pickRightMost(req.headers.get("x-vercel-forwarded-for")),
    sanitizeForwardedToken(req.headers.get("cf-connecting-ip") ?? ""),
    sanitizeForwardedToken(req.headers.get("x-real-ip") ?? ""),
    pickRightMost(req.headers.get("x-forwarded-for")),
  ];
  for (const ip of candidates) {
    if (ip && isValidIp(ip)) return ip;
  }
  return "unknown";
}
