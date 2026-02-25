import pg from "pg";
import { getEnv } from "./env";

const { Pool } = pg;
const SCHEMA_READY_MARKER_KEY = "schema_ready_v9_7_rate_limit_and_withdraw_state_machine";

declare global {
  // eslint-disable-next-line no-var
  var __cashbridge_pool: pg.Pool | undefined;
  // eslint-disable-next-line no-var
  var __cashbridge_schema_ready: boolean | undefined;
  // eslint-disable-next-line no-var
  var __cashbridge_schema_promise: Promise<void> | undefined;
}

function createPool() {
  const env = getEnv();
  const requiresSsl = /sslmode=require/i.test(env.DATABASE_URL);
  const allowInsecureSsl = process.env.DATABASE_SSL_INSECURE_SKIP_VERIFY === "1";
  const ssl = requiresSsl
    ? { rejectUnauthorized: !allowInsecureSsl }
    : undefined;
  return new Pool({
    connectionString: env.DATABASE_URL,
    ssl,
    max: 5,
    connectionTimeoutMillis: 4000,
    idleTimeoutMillis: 10000,
    query_timeout: 12000,
  });
}

async function isCoreSchemaReady(pool: pg.Pool): Promise<boolean> {
  const row = (await pool.query(
    `SELECT
      to_regclass('public.users') IS NOT NULL AS users_ok,
      to_regclass('public.wallets') IS NOT NULL AS wallets_ok,
      to_regclass('public.user_referral_aliases') IS NOT NULL AS referral_aliases_ok,
      to_regclass('public.fund_nav') IS NOT NULL AS fund_nav_ok,
      to_regclass('public.user_balance_snapshots') IS NOT NULL AS snapshots_ok,
      to_regclass('public.user_activity') IS NOT NULL AS activity_ok,
      to_regclass('public.user_notifications') IS NOT NULL AS notifications_ok,
      to_regclass('public.user_push_subscriptions') IS NOT NULL AS push_subscriptions_ok,
      to_regclass('public.daily_cache') IS NOT NULL AS daily_cache_ok,
      to_regclass('public.user_passkeys') IS NOT NULL AS passkeys_ok,
      to_regclass('public.auth_events') IS NOT NULL AS auth_events_ok,
      to_regclass('public.user_seed_backups') IS NOT NULL AS seed_backups_ok,
      to_regclass('public.passkey_challenge_nonces') IS NOT NULL AS passkey_nonces_ok,
      to_regclass('public.withdraw_intents') IS NOT NULL AS withdraw_intents_ok,
      to_regclass('public.rate_limit_buckets') IS NOT NULL AS rate_limit_buckets_ok,
      to_regclass('public.withdraw_transactions') IS NOT NULL AS withdraw_transactions_ok,
      to_regclass('public.schema_meta') IS NOT NULL AS schema_meta_ok`,
  )).rows[0] as Record<string, boolean> | undefined;
  if (!row) return false;
  if (!Object.values(row).every(Boolean)) return false;

  const requiredColumns: Array<[string, string]> = [
    ["users", "username"],
    ["users", "preferred_lang"],
    ["users", "referral_code"],
    ["users", "referred_by"],
    ["users", "bonus_usd"],
    ["users", "pin_login_enabled"],
    ["users", "admin_note"],
    ["users", "is_ambassador"],
    ["user_referral_aliases", "owner_user_id"],
    ["user_referral_aliases", "referred_user_id"],
    ["user_referral_aliases", "alias"],
    ["user_passkeys", "last_used_at"],
    ["user_passkeys", "device_type"],
    ["user_passkeys", "backed_up"],
    ["user_passkeys", "transports"],
    ["auth_events", "auth_method"],
    ["auth_events", "failure_reason"],
    ["daily_cache", "payload_json"],
    ["daily_cache", "cache_key"],
    ["user_notifications", "user_id"],
    ["user_notifications", "kind"],
    ["user_notifications", "title"],
    ["user_notifications", "payload_json"],
    ["user_notifications", "dedupe_key"],
    ["user_notifications", "read_at"],
    ["user_push_subscriptions", "user_id"],
    ["user_push_subscriptions", "endpoint"],
    ["user_push_subscriptions", "subscription_json"],
    ["user_push_subscriptions", "disabled_at"],
    ["user_push_subscriptions", "last_success_at"],
    ["user_push_subscriptions", "last_error_at"],
    ["user_seed_backups", "wallet_address"],
    ["user_seed_backups", "encrypted_mnemonic"],
    ["user_seed_backups", "last_credential_id"],
    ["passkey_challenge_nonces", "nonce"],
    ["passkey_challenge_nonces", "flow"],
    ["passkey_challenge_nonces", "expires_at"],
    ["passkey_challenge_nonces", "consumed_at"],
    ["withdraw_intents", "intent_id"],
    ["withdraw_intents", "user_id"],
    ["withdraw_intents", "wallet_address"],
    ["withdraw_intents", "to_address"],
    ["withdraw_intents", "amount_raw"],
    ["withdraw_intents", "network"],
    ["withdraw_intents", "expires_at"],
    ["withdraw_intents", "consumed_at"],
    ["withdraw_intents", "submitted_tx_hash"],
    ["rate_limit_buckets", "rate_key"],
    ["rate_limit_buckets", "window_start"],
    ["rate_limit_buckets", "window_ms"],
    ["rate_limit_buckets", "hit_count"],
    ["rate_limit_buckets", "expires_at"],
    ["withdraw_transactions", "intent_id"],
    ["withdraw_transactions", "user_id"],
    ["withdraw_transactions", "wallet_address"],
    ["withdraw_transactions", "to_address"],
    ["withdraw_transactions", "amount_raw"],
    ["withdraw_transactions", "network"],
    ["withdraw_transactions", "tx_hash"],
    ["withdraw_transactions", "status"],
    ["withdraw_transactions", "confirmations"],
    ["withdraw_transactions", "submitted_at"],
    ["withdraw_transactions", "confirmed_at"],
    ["withdraw_transactions", "last_checked_at"],
    ["withdraw_transactions", "last_error"],
  ];
  const valuesSql = requiredColumns
    .map((_, idx) => `($${idx * 2 + 1}, $${idx * 2 + 2})`)
    .join(", ");
  const params = requiredColumns.flat();
  const missing = await pool.query(
    `SELECT rc.table_name, rc.column_name
     FROM (VALUES ${valuesSql}) AS rc(table_name, column_name)
     LEFT JOIN information_schema.columns c
       ON c.table_schema = 'public'
      AND c.table_name = rc.table_name
      AND c.column_name = rc.column_name
     WHERE c.column_name IS NULL`,
    params,
  );
  return missing.rowCount === 0;
}

async function tryFastSchemaReady(pool: pg.Pool): Promise<boolean> {
  let markerFound = false;
  try {
    const marker = (await pool.query(
      `SELECT meta_value
       FROM schema_meta
       WHERE meta_key = $1
       LIMIT 1`,
      [SCHEMA_READY_MARKER_KEY],
    )).rows[0];
    markerFound = Boolean(marker?.meta_value);
  } catch {
    // schema_meta may not exist yet
  }

  try {
    const coreReady = await isCoreSchemaReady(pool);
    if (!coreReady) return false;

    if (markerFound) return true;

    // Best effort marker update; do not block runtime if DB role cannot run DDL.
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS schema_meta (
          meta_key    TEXT PRIMARY KEY,
          meta_value  TEXT NOT NULL,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
        );
      `);
      await pool.query(
        `INSERT INTO schema_meta (meta_key, meta_value)
         VALUES ($1, $2)
         ON CONFLICT (meta_key)
         DO UPDATE SET
           meta_value = EXCLUDED.meta_value,
           updated_at = now()`,
        [SCHEMA_READY_MARKER_KEY, new Date().toISOString()],
      );
    } catch {
      // ignore marker persistence failures
    }
    return true;
  } catch {
    return false;
  }
}

export function getPool(): pg.Pool {
  if (!globalThis.__cashbridge_pool) globalThis.__cashbridge_pool = createPool();
  return globalThis.__cashbridge_pool;
}

export async function ensureSchema(): Promise<void> {
  if (globalThis.__cashbridge_schema_ready) return;
  if (globalThis.__cashbridge_schema_promise) {
    await globalThis.__cashbridge_schema_promise;
    return;
  }

  globalThis.__cashbridge_schema_promise = (async () => {
    const pool = getPool();
    const fastReady = await tryFastSchemaReady(pool);
    if (fastReady) {
      globalThis.__cashbridge_schema_ready = true;
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id         BIGSERIAL PRIMARY KEY,
        phone      TEXT UNIQUE NOT NULL,
        name       TEXT,
        pin_hash   TEXT NOT NULL,
        role       TEXT NOT NULL DEFAULT 'USER',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS preferred_lang TEXT NOT NULL DEFAULT 'en';`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_code TEXT;`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by BIGINT REFERENCES users(id) ON DELETE SET NULL;`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS bonus_usd NUMERIC NOT NULL DEFAULT 0;`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_login_enabled BOOLEAN NOT NULL DEFAULT TRUE;`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_note TEXT;`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_ambassador BOOLEAN NOT NULL DEFAULT FALSE;`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS user_referral_aliases (
        id               BIGSERIAL PRIMARY KEY,
        owner_user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        referred_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        alias            TEXT NOT NULL,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE(owner_user_id, referred_user_id),
        CHECK (owner_user_id <> referred_user_id)
      );
    `);
    await client.query(`ALTER TABLE user_referral_aliases ADD COLUMN IF NOT EXISTS owner_user_id BIGINT;`);
    await client.query(`ALTER TABLE user_referral_aliases ADD COLUMN IF NOT EXISTS referred_user_id BIGINT;`);
    await client.query(`ALTER TABLE user_referral_aliases ADD COLUMN IF NOT EXISTS alias TEXT;`);
    await client.query(`ALTER TABLE user_referral_aliases ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS wallets (
        id         BIGSERIAL PRIMARY KEY,
        user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        address    TEXT NOT NULL,
        type       TEXT NOT NULL DEFAULT 'VESPR',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS fund_nav (
        id         BIGSERIAL PRIMARY KEY,
        fund       TEXT NOT NULL,
        nav_usd    NUMERIC NOT NULL,
        nav_date   DATE NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE(fund, nav_date)
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS user_balance_snapshots (
        id            BIGSERIAL PRIMARY KEY,
        user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        snapshot_date DATE NOT NULL,
        lybi_balance  NUMERIC NOT NULL DEFAULT 0,
        total_usd     NUMERIC NOT NULL DEFAULT 0,
        nav_usd       NUMERIC,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE(user_id, snapshot_date)
      );
    `);
    await client.query(`ALTER TABLE user_balance_snapshots ADD COLUMN IF NOT EXISTS lybi_balance NUMERIC NOT NULL DEFAULT 0;`);
    await client.query(`ALTER TABLE user_balance_snapshots ADD COLUMN IF NOT EXISTS total_usd NUMERIC NOT NULL DEFAULT 0;`);
    await client.query(`ALTER TABLE user_balance_snapshots ADD COLUMN IF NOT EXISTS nav_usd NUMERIC;`);
    await client.query(`ALTER TABLE user_balance_snapshots ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS user_activity (
        id            BIGSERIAL PRIMARY KEY,
        user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        activity_type TEXT NOT NULL,
        amount_usd    NUMERIC NOT NULL DEFAULT 0,
        amount_lybi   NUMERIC,
        tx_hash       TEXT,
        note          TEXT,
        activity_date DATE NOT NULL DEFAULT CURRENT_DATE,
        reference_key TEXT,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS user_notifications (
        id            BIGSERIAL PRIMARY KEY,
        user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind          TEXT NOT NULL,
        title         TEXT NOT NULL,
        body          TEXT,
        payload_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
        dedupe_key    TEXT NOT NULL,
        read_at       TIMESTAMPTZ,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS user_id BIGINT;`);
    await client.query(`ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS kind TEXT;`);
    await client.query(`ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS title TEXT;`);
    await client.query(`ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS body TEXT;`);
    await client.query(`ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS payload_json JSONB NOT NULL DEFAULT '{}'::jsonb;`);
    await client.query(`ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS dedupe_key TEXT;`);
    await client.query(`ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;`);
    await client.query(`ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS user_push_subscriptions (
        id                BIGSERIAL PRIMARY KEY,
        user_id           BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        endpoint          TEXT NOT NULL,
        subscription_json JSONB NOT NULL,
        user_agent        TEXT,
        created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_success_at   TIMESTAMPTZ,
        last_error_at     TIMESTAMPTZ,
        last_error        TEXT,
        disabled_at       TIMESTAMPTZ,
        UNIQUE(user_id, endpoint)
      );
    `);
    await client.query(`ALTER TABLE user_push_subscriptions ADD COLUMN IF NOT EXISTS user_id BIGINT;`);
    await client.query(`ALTER TABLE user_push_subscriptions ADD COLUMN IF NOT EXISTS endpoint TEXT;`);
    await client.query(`ALTER TABLE user_push_subscriptions ADD COLUMN IF NOT EXISTS subscription_json JSONB NOT NULL DEFAULT '{}'::jsonb;`);
    await client.query(`ALTER TABLE user_push_subscriptions ADD COLUMN IF NOT EXISTS user_agent TEXT;`);
    await client.query(`ALTER TABLE user_push_subscriptions ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();`);
    await client.query(`ALTER TABLE user_push_subscriptions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();`);
    await client.query(`ALTER TABLE user_push_subscriptions ADD COLUMN IF NOT EXISTS last_success_at TIMESTAMPTZ;`);
    await client.query(`ALTER TABLE user_push_subscriptions ADD COLUMN IF NOT EXISTS last_error_at TIMESTAMPTZ;`);
    await client.query(`ALTER TABLE user_push_subscriptions ADD COLUMN IF NOT EXISTS last_error TEXT;`);
    await client.query(`ALTER TABLE user_push_subscriptions ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ;`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS user_first_lybi_deposits (
        id               BIGSERIAL PRIMARY KEY,
        user_id          BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        wallet_address   TEXT NOT NULL,
        tx_hash          TEXT NOT NULL,
        block_time       TIMESTAMPTZ,
        amount_lybi      NUMERIC,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE(user_id),
        UNIQUE(tx_hash)
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS user_passkeys (
        id                    BIGSERIAL PRIMARY KEY,
        user_id               BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        credential_id         TEXT NOT NULL UNIQUE,
        credential_public_key TEXT NOT NULL,
        counter               BIGINT NOT NULL DEFAULT 0,
        transports            TEXT[] NOT NULL DEFAULT '{}',
        device_type           TEXT,
        backed_up             BOOLEAN,
        created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_used_at          TIMESTAMPTZ,
        updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS user_seed_backups (
        user_id            BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        wallet_address     TEXT NOT NULL,
        encrypted_mnemonic TEXT NOT NULL,
        last_credential_id TEXT NOT NULL,
        created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`ALTER TABLE user_seed_backups ADD COLUMN IF NOT EXISTS wallet_address TEXT;`);
    await client.query(`ALTER TABLE user_seed_backups ADD COLUMN IF NOT EXISTS encrypted_mnemonic TEXT;`);
    await client.query(`ALTER TABLE user_seed_backups ADD COLUMN IF NOT EXISTS last_credential_id TEXT;`);
    await client.query(`ALTER TABLE user_seed_backups ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS auth_events (
        id             BIGSERIAL PRIMARY KEY,
        user_id        BIGINT REFERENCES users(id) ON DELETE SET NULL,
        identifier     TEXT,
        auth_method    TEXT NOT NULL,
        succeeded      BOOLEAN NOT NULL,
        failure_reason TEXT,
        ip             TEXT,
        user_agent     TEXT,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS passkey_challenge_nonces (
        nonce       TEXT PRIMARY KEY,
        flow        TEXT NOT NULL,
        user_id     BIGINT REFERENCES users(id) ON DELETE CASCADE,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at  TIMESTAMPTZ NOT NULL,
        consumed_at TIMESTAMPTZ
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS withdraw_intents (
        intent_id         TEXT PRIMARY KEY,
        user_id           BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        wallet_address    TEXT NOT NULL,
        to_address        TEXT NOT NULL,
        amount_raw        TEXT NOT NULL,
        network           TEXT NOT NULL,
        created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at        TIMESTAMPTZ NOT NULL,
        consumed_at       TIMESTAMPTZ,
        submitted_tx_hash TEXT
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS rate_limit_buckets (
        rate_key     TEXT NOT NULL,
        window_start TIMESTAMPTZ NOT NULL,
        window_ms    INTEGER NOT NULL,
        hit_count    INTEGER NOT NULL DEFAULT 0,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at   TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (rate_key, window_start)
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS withdraw_transactions (
        id             BIGSERIAL PRIMARY KEY,
        intent_id      TEXT REFERENCES withdraw_intents(intent_id) ON DELETE SET NULL,
        user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        wallet_address TEXT NOT NULL,
        to_address     TEXT NOT NULL,
        amount_raw     TEXT NOT NULL,
        network        TEXT NOT NULL,
        tx_hash        TEXT NOT NULL UNIQUE,
        status         TEXT NOT NULL DEFAULT 'SUBMITTED',
        confirmations  INTEGER NOT NULL DEFAULT 0,
        block_height   BIGINT,
        block_hash     TEXT,
        submitted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        first_seen_at  TIMESTAMPTZ,
        confirmed_at   TIMESTAMPTZ,
        last_checked_at TIMESTAMPTZ,
        last_error     TEXT,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS intent_id TEXT;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS user_id BIGINT;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS wallet_address TEXT;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS to_address TEXT;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS amount_raw TEXT;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS network TEXT;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS tx_hash TEXT;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'SUBMITTED';`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS confirmations INTEGER NOT NULL DEFAULT 0;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS block_height BIGINT;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS block_hash TEXT;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ NOT NULL DEFAULT now();`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS first_seen_at TIMESTAMPTZ;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS last_error TEXT;`);
    await client.query(`ALTER TABLE withdraw_transactions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();`);
    await client.query(`ALTER TABLE user_activity ADD COLUMN IF NOT EXISTS amount_lybi NUMERIC;`);
    await client.query(`ALTER TABLE user_activity ADD COLUMN IF NOT EXISTS tx_hash TEXT;`);
    await client.query(`ALTER TABLE user_activity ADD COLUMN IF NOT EXISTS note TEXT;`);
    await client.query(`ALTER TABLE user_activity ADD COLUMN IF NOT EXISTS activity_date DATE NOT NULL DEFAULT CURRENT_DATE;`);
    await client.query(`ALTER TABLE user_activity ADD COLUMN IF NOT EXISTS reference_key TEXT;`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS daily_cache (
        id           BIGSERIAL PRIMARY KEY,
        cache_key    TEXT NOT NULL,
        cache_date   DATE NOT NULL,
        payload_json JSONB NOT NULL,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE(cache_key, cache_date)
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS web_vitals_events (
        id            BIGSERIAL PRIMARY KEY,
        metric_name   TEXT NOT NULL,
        metric_value  DOUBLE PRECISION NOT NULL,
        rating        TEXT,
        delta         DOUBLE PRECISION,
        metric_id     TEXT,
        path          TEXT,
        user_agent    TEXT,
        is_mobile     BOOLEAN,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_meta (
        meta_key    TEXT PRIMARY KEY,
        meta_value  TEXT NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    await client.query(`CREATE INDEX IF NOT EXISTS idx_wallets_user_id ON wallets(user_id);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_users_referred_by ON users(referred_by);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_nav_fund_date ON fund_nav(fund, nav_date);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_snapshots_user_date ON user_balance_snapshots(user_id, snapshot_date DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_referral_alias_owner ON user_referral_aliases(owner_user_id);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_referral_alias_referred ON user_referral_aliases(referred_user_id);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_activity_user_date ON user_activity(user_id, activity_date DESC, created_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_user_activity_tx_hash ON user_activity(user_id, tx_hash);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_user_notifications_user_created ON user_notifications(user_id, created_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_user_notifications_user_unread ON user_notifications(user_id, read_at, created_at DESC);`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_notifications_dedupe_unique ON user_notifications(user_id, dedupe_key);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_user_push_subscriptions_user_updated ON user_push_subscriptions(user_id, updated_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_user_push_subscriptions_enabled ON user_push_subscriptions(user_id, disabled_at, updated_at DESC);`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_push_subscriptions_user_endpoint_unique ON user_push_subscriptions(user_id, endpoint);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_user_first_lybi_user ON user_first_lybi_deposits(user_id);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_user_passkeys_user_id ON user_passkeys(user_id);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_user_seed_backups_updated ON user_seed_backups(updated_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_auth_events_user_created ON auth_events(user_id, created_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_auth_events_created ON auth_events(created_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_passkey_nonces_exp ON passkey_challenge_nonces(expires_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_passkey_nonces_user_flow ON passkey_challenge_nonces(user_id, flow, created_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_withdraw_intents_user_created ON withdraw_intents(user_id, created_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_withdraw_intents_exp ON withdraw_intents(expires_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_exp ON rate_limit_buckets(expires_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_withdraw_transactions_user_created ON withdraw_transactions(user_id, created_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_withdraw_transactions_status_submitted ON withdraw_transactions(status, submitted_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_withdraw_transactions_last_checked ON withdraw_transactions(last_checked_at DESC);`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_withdraw_transactions_tx_hash_unique ON withdraw_transactions(tx_hash);`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_withdraw_transactions_intent_unique ON withdraw_transactions(intent_id) WHERE intent_id IS NOT NULL;`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_daily_cache_key_date ON daily_cache(cache_key, cache_date DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_web_vitals_events_created ON web_vitals_events(created_at DESC);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_web_vitals_events_name_created ON web_vitals_events(metric_name, created_at DESC);`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_unique ON users(username) WHERE username IS NOT NULL;`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_referral_code_unique ON users(referral_code) WHERE referral_code IS NOT NULL;`);
    await client.query(`
      DELETE FROM user_activity ua
      USING user_activity newer
      WHERE ua.id < newer.id
        AND ua.user_id = newer.user_id
        AND ua.reference_key IS NOT NULL
        AND ua.reference_key = newer.reference_key
    `);
    await client.query(`DROP INDEX IF EXISTS idx_user_activity_ref;`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_activity_ref_unique ON user_activity(user_id, reference_key);`);
    await client.query(
      `INSERT INTO schema_meta (meta_key, meta_value)
       VALUES ($1, $2)
       ON CONFLICT (meta_key)
       DO UPDATE SET
         meta_value = EXCLUDED.meta_value,
         updated_at = now()`,
      [SCHEMA_READY_MARKER_KEY, new Date().toISOString()],
    );

      await client.query("COMMIT");
      globalThis.__cashbridge_schema_ready = true;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  })();

  try {
    await globalThis.__cashbridge_schema_promise;
  } finally {
    globalThis.__cashbridge_schema_promise = undefined;
  }
}
