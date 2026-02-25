import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import type { AuthenticatorTransportFuture } from "@simplewebauthn/types";
import { getPool } from "./db";
import {
  decodePasskeyChallenge,
  encodePasskeyChallenge,
  type PasskeyChallengeSession,
} from "./passkeyChallengeToken";
import {
  decodePasskeyRestoreSession,
  encodePasskeyRestoreSession,
  type PasskeyRestoreSession,
} from "./passkeyRestoreToken";

const PASSKEY_CHALLENGE_COOKIE = "cashbridge_passkey_challenge";
const PASSKEY_CHALLENGE_MAX_AGE_SECONDS = 60 * 10;
const PASSKEY_RESTORE_COOKIE = "cashbridge_passkey_restore";
const PASSKEY_RESTORE_MAX_AGE_SECONDS = 60 * 3;
const PASSKEY_CHALLENGE_NONCE_TTL_SECONDS = 60 * 10;
const PASSKEY_VOLATILE_NONCE_PREFIX = "volatile:";
const PASSKEY_PLAIN_SESSION_PREFIX = "plain:";
export type { PasskeyChallengeSession };
export type { PasskeyRestoreSession };

declare global {
  // eslint-disable-next-line no-var
  var __cashbridge_passkey_volatile_nonces:
    | Map<string, { flow: PasskeyChallengeSession["flow"]; userId: number | null; expiresAt: number }>
    | undefined;
}

export type PasskeyUser = {
  id: number;
  phone: string;
  username: string | null;
  name: string | null;
  role: "ADMIN" | "USER";
};

export type StoredPasskey = {
  id: number;
  userId: number;
  credentialId: string;
  credentialPublicKey: string;
  counter: number;
  transports: AuthenticatorTransportFuture[];
  deviceType: string | null;
  backedUp: boolean | null;
};

const ALLOWED_TRANSPORTS: Set<AuthenticatorTransportFuture> = new Set([
  "ble",
  "cable",
  "hybrid",
  "internal",
  "nfc",
  "smart-card",
  "usb",
]);

function secureCookiesEnabled(): boolean {
  // Prefer explicit APP_ORIGIN so that HTTPS staging environments (NODE_ENV !== "production")
  // still receive Secure cookies, and local HTTP dev environments don't (even if NODE_ENV is set).
  const origin = process.env.APP_ORIGIN?.trim();
  if (origin) return origin.startsWith("https://");
  return process.env.NODE_ENV === "production";
}

function parseTransports(value: unknown): AuthenticatorTransportFuture[] {
  if (!Array.isArray(value)) return [];
  const out: AuthenticatorTransportFuture[] = [];
  for (const item of value) {
    const asText = String(item ?? "").trim() as AuthenticatorTransportFuture;
    if (ALLOWED_TRANSPORTS.has(asText)) out.push(asText);
  }
  return out;
}

function isFreshIso(iso: string | null | undefined, ttlSeconds: number): boolean {
  if (!iso) return false;
  const ms = Date.parse(String(iso));
  if (!Number.isFinite(ms)) return false;
  return Date.now() - ms <= Math.max(1, ttlSeconds) * 1000;
}

function encodePlainSession(payload: unknown): string {
  const json = JSON.stringify(payload);
  return `${PASSKEY_PLAIN_SESSION_PREFIX}${Buffer.from(json, "utf8").toString("base64url")}`;
}

function decodePlainSession<T>(raw: string): T | null {
  if (!raw.startsWith(PASSKEY_PLAIN_SESSION_PREFIX)) return null;
  const b64 = raw.slice(PASSKEY_PLAIN_SESSION_PREFIX.length);
  if (!b64) return null;
  try {
    return JSON.parse(Buffer.from(b64, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

function normalizeChallengeSessionLoose(input: unknown): PasskeyChallengeSession | null {
  if (!input || typeof input !== "object") return null;
  const v = input as Record<string, unknown>;
  const flow = v.flow === "register" || v.flow === "authenticate" ? v.flow : null;
  const challenge = String(v.challenge ?? "").trim();
  const challengeNonce = String(v.challengeNonce ?? "").trim();
  const rpID = String(v.rpID ?? "").trim();
  const origin = String(v.origin ?? "").trim();
  const createdAt = String(v.createdAt ?? "").trim();
  const userIdRaw = v.userId;
  const userId = userIdRaw === null || userIdRaw === undefined || userIdRaw === ""
    ? null
    : Number(userIdRaw);
  if (!flow || !challenge || !challengeNonce || !rpID || !origin || !createdAt) return null;
  if (!isFreshIso(createdAt, PASSKEY_CHALLENGE_MAX_AGE_SECONDS)) return null;
  if (userId !== null && (!Number.isFinite(userId) || userId <= 0)) return null;

  const signupRaw = v.signup && typeof v.signup === "object" ? v.signup as Record<string, unknown> : null;
  const signup = signupRaw
    ? {
        phone: String(signupRaw.phone ?? "").trim(),
        name: signupRaw.name ? String(signupRaw.name) : null,
        username: signupRaw.username ? String(signupRaw.username) : null,
        referralCode: signupRaw.referralCode ? String(signupRaw.referralCode) : null,
        walletAddress: String(signupRaw.walletAddress ?? "").trim(),
      }
    : undefined;

  return {
    flow,
    challenge,
    challengeNonce,
    userId,
    rpID,
    origin,
    createdAt,
    signup,
  };
}

function normalizeRestoreSessionLoose(input: unknown): PasskeyRestoreSession | null {
  if (!input || typeof input !== "object") return null;
  const v = input as Record<string, unknown>;
  const userId = Number(v.userId);
  const credentialId = String(v.credentialId ?? "").trim();
  const createdAt = String(v.createdAt ?? "").trim();
  if (!Number.isFinite(userId) || userId <= 0) return null;
  if (!credentialId || !createdAt) return null;
  if (!isFreshIso(createdAt, PASSKEY_RESTORE_MAX_AGE_SECONDS)) return null;
  return {
    userId,
    credentialId,
    createdAt,
  };
}

function getVolatileNonceStore(): Map<string, { flow: PasskeyChallengeSession["flow"]; userId: number | null; expiresAt: number }> {
  if (!globalThis.__cashbridge_passkey_volatile_nonces) {
    globalThis.__cashbridge_passkey_volatile_nonces = new Map();
  }
  return globalThis.__cashbridge_passkey_volatile_nonces;
}

function putVolatileNonce(input: {
  nonce: string;
  flow: PasskeyChallengeSession["flow"];
  userId: number | null;
  ttlSeconds: number;
}): string {
  const bareNonce = String(input.nonce || "").trim() || crypto.randomUUID();
  const nonce = `${PASSKEY_VOLATILE_NONCE_PREFIX}${bareNonce}`;
  const expiresAt = Date.now() + Math.max(1, input.ttlSeconds) * 1000;
  const store = getVolatileNonceStore();
  store.set(nonce, {
    flow: input.flow,
    userId: input.userId,
    expiresAt,
  });

  // Best-effort cleanup to keep memory bounded.
  for (const [k, v] of store) {
    if (v.expiresAt <= Date.now()) store.delete(k);
  }
  if (store.size > 10_000) {
    const entries = [...store.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt);
    const toDrop = entries.slice(0, Math.max(1, Math.floor(entries.length / 2)));
    for (const [k] of toDrop) store.delete(k);
  }

  return nonce;
}

function consumeVolatileNonce(input: {
  nonce: string;
  flow: PasskeyChallengeSession["flow"];
  userId: number | null;
}): boolean {
  const nonce = String(input.nonce ?? "").trim();
  if (!nonce || !nonce.startsWith(PASSKEY_VOLATILE_NONCE_PREFIX)) return false;
  const store = getVolatileNonceStore();
  const entry = store.get(nonce);
  if (!entry) return false;
  if (entry.expiresAt <= Date.now()) {
    store.delete(nonce);
    return false;
  }
  const userMatches = entry.userId === input.userId
    || (entry.userId === null && input.userId === null);
  if (!userMatches || entry.flow !== input.flow) return false;
  store.delete(nonce);
  return true;
}

function normalizeHostCandidate(raw: string): string {
  return raw
    .trim()
    .replace(/^\.+/, "")
    .replace(/\.+$/, "")
    .toLowerCase();
}

function isValidRpIdHost(host: string): boolean {
  if (!host) return false;
  if (host === "localhost") return true;
  return /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host);
}

function normalizeRpId(raw: string | undefined, fallbackHostname: string): string {
  const fallback = normalizeHostCandidate(fallbackHostname) || "localhost";
  const candidateRaw = String(raw ?? "").trim();
  if (!candidateRaw) return fallback;

  const candidates = [candidateRaw];
  if (!candidateRaw.includes("://")) {
    candidates.push(`https://${candidateRaw}`);
    candidates.push(`http://${candidateRaw}`);
  }

  for (const candidate of candidates) {
    try {
      const parsed = new URL(candidate);
      const host = normalizeHostCandidate(parsed.hostname);
      if (isValidRpIdHost(host)) return host;
      continue;
    } catch {
      // try plain host parsing below
    }
    const host = normalizeHostCandidate(candidate.split("/")[0] ?? "");
    if (isValidRpIdHost(host)) return host;
  }

  const plainHost = normalizeHostCandidate(candidateRaw.replace(/^https?:\/\//i, "").split("/")[0] ?? "");
  if (isValidRpIdHost(plainHost)) return plainHost;
  return fallback;
}

function normalizeOrigin(raw: string | undefined, fallbackOrigin: string): string {
  const fallback = fallbackOrigin;
  const candidateRaw = String(raw ?? "").trim();
  if (!candidateRaw) return fallback;

  const fallbackProtocol = (() => {
    try {
      const parsed = new URL(fallbackOrigin);
      return parsed.protocol === "http:" ? "http:" : "https:";
    } catch {
      return "https:";
    }
  })();

  const candidates = [candidateRaw];
  if (!candidateRaw.includes("://")) {
    candidates.push(`${fallbackProtocol}//${candidateRaw}`);
  }

  for (const candidate of candidates) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      const host = normalizeHostCandidate(parsed.hostname);
      if (!isValidRpIdHost(host)) continue;
      return parsed.origin;
    } catch {
      // try next candidate
    }
  }

  return fallback;
}

export function getPasskeyRuntime(req: NextRequest): {
  rpID: string;
  origin: string;
  rpName: string;
} {
  const url = new URL(req.url);
  const rpID = normalizeRpId(process.env.PASSKEY_RP_ID, url.hostname);
  const origin = normalizeOrigin(process.env.PASSKEY_ORIGIN, url.origin);
  const rpName = process.env.PASSKEY_RP_NAME?.trim() || process.env.APP_NAME?.trim() || "cashbridge";
  return { rpID, origin, rpName };
}

export function setPasskeyChallenge(session: PasskeyChallengeSession): void {
  let value: string;
  try {
    value = encodePasskeyChallenge(session);
  } catch {
    value = encodePlainSession(session);
  }
  cookies().set(PASSKEY_CHALLENGE_COOKIE, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookiesEnabled(),
    path: "/",
    maxAge: PASSKEY_CHALLENGE_MAX_AGE_SECONDS,
  });
}

export function readPasskeyChallenge(): PasskeyChallengeSession | null {
  const raw = cookies().get(PASSKEY_CHALLENGE_COOKIE)?.value;
  if (!raw) return null;
  const plain = decodePlainSession<unknown>(raw);
  if (plain) return normalizeChallengeSessionLoose(plain);
  return decodePasskeyChallenge(raw);
}

export function clearPasskeyChallenge(): void {
  cookies().set(PASSKEY_CHALLENGE_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookiesEnabled(),
    path: "/",
    maxAge: 0,
  });
}

export function setPasskeyRestoreSession(session: PasskeyRestoreSession): void {
  let value: string;
  try {
    value = encodePasskeyRestoreSession(session);
  } catch {
    value = encodePlainSession(session);
  }
  cookies().set(PASSKEY_RESTORE_COOKIE, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookiesEnabled(),
    path: "/",
    maxAge: PASSKEY_RESTORE_MAX_AGE_SECONDS,
  });
}

export function readPasskeyRestoreSession(): PasskeyRestoreSession | null {
  const raw = cookies().get(PASSKEY_RESTORE_COOKIE)?.value;
  if (!raw) return null;
  const plain = decodePlainSession<unknown>(raw);
  if (plain) return normalizeRestoreSessionLoose(plain);
  return decodePasskeyRestoreSession(raw);
}

export function clearPasskeyRestoreSession(): void {
  cookies().set(PASSKEY_RESTORE_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookiesEnabled(),
    path: "/",
    maxAge: 0,
  });
}

export async function findUserByIdentifier(identifier: string): Promise<PasskeyUser | null> {
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT id, phone, username, name, role
     FROM users
     WHERE phone = $1 OR LOWER(username) = LOWER($1)
     LIMIT 1`,
    [identifier],
  );
  const user = rows[0];
  if (!user) return null;
  return {
    id: Number(user.id),
    phone: String(user.phone),
    username: user.username ? String(user.username) : null,
    name: user.name ? String(user.name) : null,
    role: String(user.role) === "ADMIN" ? "ADMIN" : "USER",
  };
}

export async function getUserById(userId: number): Promise<PasskeyUser | null> {
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT id, phone, username, name, role
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [userId],
  );
  const user = rows[0];
  if (!user) return null;
  return {
    id: Number(user.id),
    phone: String(user.phone),
    username: user.username ? String(user.username) : null,
    name: user.name ? String(user.name) : null,
    role: String(user.role) === "ADMIN" ? "ADMIN" : "USER",
  };
}

export async function listUserPasskeys(userId: number): Promise<StoredPasskey[]> {
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT id, user_id, credential_id, credential_public_key, counter, transports, device_type, backed_up
     FROM user_passkeys
     WHERE user_id = $1
     ORDER BY id ASC`,
    [userId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id),
    credentialId: String(row.credential_id),
    credentialPublicKey: String(row.credential_public_key),
    counter: Number(row.counter ?? 0),
    transports: parseTransports(row.transports),
    deviceType: row.device_type ? String(row.device_type) : null,
    backedUp: row.backed_up === null || row.backed_up === undefined ? null : Boolean(row.backed_up),
  }));
}

export async function getPasskeyByCredential(
  credentialId: string,
  userId?: number,
): Promise<StoredPasskey | null> {
  const pool = getPool();
  const params: unknown[] = [credentialId];
  const whereUser = userId ? " AND user_id = $2" : "";
  if (userId) params.push(userId);
  const { rows } = await pool.query(
    `SELECT id, user_id, credential_id, credential_public_key, counter, transports, device_type, backed_up
     FROM user_passkeys
     WHERE credential_id = $1${whereUser}
     LIMIT 1`,
    params,
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    credentialId: String(row.credential_id),
    credentialPublicKey: String(row.credential_public_key),
    counter: Number(row.counter ?? 0),
    transports: parseTransports(row.transports),
    deviceType: row.device_type ? String(row.device_type) : null,
    backedUp: row.backed_up === null || row.backed_up === undefined ? null : Boolean(row.backed_up),
  };
}

export async function upsertUserPasskey(input: {
  userId: number;
  credentialId: string;
  credentialPublicKey: string;
  counter: number;
  transports: AuthenticatorTransportFuture[];
  deviceType: string | null;
  backedUp: boolean | null;
}): Promise<void> {
  const pool = getPool();
  await pool.query(
    `INSERT INTO user_passkeys (
      user_id, credential_id, credential_public_key, counter, transports, device_type, backed_up, updated_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,now())
    ON CONFLICT (credential_id)
    DO UPDATE SET
      user_id = EXCLUDED.user_id,
      credential_public_key = EXCLUDED.credential_public_key,
      counter = EXCLUDED.counter,
      transports = EXCLUDED.transports,
      device_type = EXCLUDED.device_type,
      backed_up = EXCLUDED.backed_up,
      updated_at = now()`,
    [
      input.userId,
      input.credentialId,
      input.credentialPublicKey,
      input.counter,
      input.transports,
      input.deviceType,
      input.backedUp,
    ],
  );
}

export async function markPasskeyUsed(passkeyId: number, counter: number): Promise<void> {
  const pool = getPool();
  await pool.query(
    `UPDATE user_passkeys
     SET counter = $1, last_used_at = now(), updated_at = now()
     WHERE id = $2`,
    [counter, passkeyId],
  );
}

export async function countUserPasskeys(userId: number): Promise<number> {
  const pool = getPool();
  const row = (await pool.query(
    `SELECT COUNT(*)::int AS c FROM user_passkeys WHERE user_id = $1`,
    [userId],
  )).rows[0];
  return Number(row?.c ?? 0);
}

export type UserPasskeySummary = {
  id: number;
  credentialShort: string;
  deviceType: string | null;
  backedUp: boolean | null;
  transports: string[];
  createdAt: string | null;
  lastUsedAt: string | null;
};

function shortCredentialId(id: string): string {
  if (!id) return "—";
  if (id.length <= 14) return id;
  return `${id.slice(0, 8)}...${id.slice(-4)}`;
}

export async function listUserPasskeysSummary(userId: number): Promise<UserPasskeySummary[]> {
  const pool = getPool();
  const rows = (await pool.query(
    `SELECT id, credential_id, device_type, backed_up, transports, created_at, last_used_at
     FROM user_passkeys
     WHERE user_id = $1
     ORDER BY created_at ASC, id ASC`,
    [userId],
  )).rows;
  return rows.map((row) => ({
    id: Number(row.id),
    credentialShort: shortCredentialId(String(row.credential_id ?? "")),
    deviceType: row.device_type ? String(row.device_type) : null,
    backedUp: row.backed_up === null || row.backed_up === undefined ? null : Boolean(row.backed_up),
    transports: Array.isArray(row.transports) ? row.transports.map((v: unknown) => String(v)) : [],
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
  }));
}

export async function createPasskeyChallengeNonce(input: {
  flow: PasskeyChallengeSession["flow"];
  userId: number | null;
}): Promise<string> {
  const nonce = crypto.randomUUID();
  try {
    const pool = getPool();
    await pool.query(
      `INSERT INTO passkey_challenge_nonces (
        nonce, flow, user_id, expires_at, created_at
      )
      VALUES ($1, $2, $3, now() + ($4 || ' seconds')::interval, now())`,
      [nonce, input.flow, input.userId, PASSKEY_CHALLENGE_NONCE_TTL_SECONDS],
    );
    // Best-effort cleanup of old rows.
    await pool.query(
      `DELETE FROM passkey_challenge_nonces
       WHERE expires_at < now() - interval '1 day'`,
    ).catch(() => undefined);
    return nonce;
  } catch {
    return putVolatileNonce({
      nonce,
      flow: input.flow,
      userId: input.userId,
      ttlSeconds: PASSKEY_CHALLENGE_NONCE_TTL_SECONDS,
    });
  }
}

export async function consumePasskeyChallengeNonce(input: {
  nonce: string;
  flow: PasskeyChallengeSession["flow"];
  userId: number | null;
}): Promise<boolean> {
  const nonce = String(input.nonce ?? "").trim();
  if (!nonce) return false;
  if (nonce.startsWith(PASSKEY_VOLATILE_NONCE_PREFIX)) {
    return consumeVolatileNonce(input);
  }
  try {
    const pool = getPool();
    const result = await pool.query(
      `UPDATE passkey_challenge_nonces
       SET consumed_at = now()
       WHERE nonce = $1
         AND flow = $2
         AND (
           ($3::bigint IS NULL AND user_id IS NULL)
           OR user_id = $3
         )
         AND consumed_at IS NULL
         AND expires_at > now()
       RETURNING nonce`,
      [nonce, input.flow, input.userId],
    );
    return (result.rowCount ?? 0) > 0;
  } catch {
    return false;
  }
}
