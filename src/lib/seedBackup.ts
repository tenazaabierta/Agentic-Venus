import crypto from "node:crypto";
import { getPool } from "./db";

const BACKUP_ALGO = "aes-256-gcm";
const BACKUP_NONCE_BYTES = 12;
const BACKUP_VERSION = 1;
const BACKUP_SALT = Buffer.from("cashbridge-seed-backup", "utf8");

type BackupEnvelope = {
  v: number;
  iv: string;
  ct: string;
  tag: string;
};

export type UserSeedBackup = {
  walletAddress: string;
  mnemonic: string;
  lastCredentialId: string;
  updatedAt: string;
};

export type UserSeedBackupMeta = {
  walletAddress: string;
  lastCredentialId: string;
  updatedAt: string;
};

let warnedJwtFallback = false;
let warnedCompatFallback = false;

function normalizeMnemonic(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

function getMasterSecret(): Buffer {
  const dedicated = process.env.SEED_BACKUP_SECRET?.trim() ?? "";
  if (dedicated.length >= 32) {
    return Buffer.from(dedicated, "utf8");
  }

  const jwt = process.env.JWT_SECRET?.trim() ?? "";
  if (jwt.length >= 32) {
    if (!warnedJwtFallback) {
      warnedJwtFallback = true;
      // eslint-disable-next-line no-console
      console.warn("[seed-backup] SEED_BACKUP_SECRET missing; using JWT_SECRET fallback for compatibility");
    }
    return Buffer.from(jwt, "utf8");
  }

  if (!warnedCompatFallback) {
    warnedCompatFallback = true;
    // eslint-disable-next-line no-console
    console.warn("[seed-backup] SEED_BACKUP_SECRET/JWT_SECRET missing; using derived compatibility secret");
  }
  const material = [
    process.env.ADMIN_SETUP_KEY?.trim() ?? "",
    process.env.DATABASE_URL?.trim() ?? "",
    process.env.BLOCKFROST_PROJECT_ID?.trim() ?? "",
    process.env.APP_ORIGIN?.trim() ?? "",
  ].join("|");
  return crypto
    .createHash("sha256")
    .update(`cashbridge-seed-backup-compat|${material || "default"}`, "utf8")
    .digest();
}

function deriveUserKey(userId: number): Buffer {
  const uid = Number(userId);
  if (!Number.isFinite(uid) || uid <= 0) {
    throw new Error("seed_backup_invalid_user_id");
  }
  const ikm = crypto.createHash("sha256").update(getMasterSecret()).digest();
  return Buffer.from(crypto.hkdfSync(
    "sha256",
    ikm,
    BACKUP_SALT,
    Buffer.from(`cashbridge-seed-backup-v1:uid:${uid}`, "utf8"),
    32,
  ));
}

function encodeEnvelope(envelope: BackupEnvelope): string {
  return Buffer.from(JSON.stringify(envelope), "utf8").toString("base64url");
}

function decodeEnvelope(value: string): BackupEnvelope | null {
  try {
    const decoded = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as BackupEnvelope;
    if (!decoded || typeof decoded !== "object") return null;
    if (decoded.v !== BACKUP_VERSION) return null;
    if (!decoded.iv || !decoded.ct || !decoded.tag) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function encryptSeedMnemonicForUser(userId: number, mnemonicRaw: string): string {
  const mnemonic = normalizeMnemonic(mnemonicRaw);
  if (!mnemonic) {
    throw new Error("seed_backup_mnemonic_missing");
  }
  const key = deriveUserKey(userId);
  const iv = crypto.randomBytes(BACKUP_NONCE_BYTES);
  const cipher = crypto.createCipheriv(BACKUP_ALGO, key, iv);
  const ciphertext = Buffer.concat([cipher.update(mnemonic, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return encodeEnvelope({
    v: BACKUP_VERSION,
    iv: iv.toString("base64url"),
    ct: ciphertext.toString("base64url"),
    tag: tag.toString("base64url"),
  });
}

export function decryptSeedMnemonicForUser(userId: number, encrypted: string): string | null {
  const envelope = decodeEnvelope(String(encrypted ?? ""));
  if (!envelope) return null;
  try {
    const key = deriveUserKey(userId);
    const iv = Buffer.from(envelope.iv, "base64url");
    const ciphertext = Buffer.from(envelope.ct, "base64url");
    const tag = Buffer.from(envelope.tag, "base64url");
    const decipher = crypto.createDecipheriv(BACKUP_ALGO, key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    const mnemonic = normalizeMnemonic(plaintext);
    return mnemonic || null;
  } catch {
    return null;
  }
}

export async function upsertUserSeedBackup(input: {
  userId: number;
  walletAddress: string;
  mnemonic: string;
  credentialId: string;
}): Promise<void> {
  const encrypted = encryptSeedMnemonicForUser(input.userId, input.mnemonic);
  const pool = getPool();
  await pool.query(
    `INSERT INTO user_seed_backups (user_id, wallet_address, encrypted_mnemonic, last_credential_id, updated_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (user_id)
     DO UPDATE SET
       wallet_address = EXCLUDED.wallet_address,
       encrypted_mnemonic = EXCLUDED.encrypted_mnemonic,
       last_credential_id = EXCLUDED.last_credential_id,
       updated_at = now()`,
    [
      input.userId,
      String(input.walletAddress ?? "").trim(),
      encrypted,
      String(input.credentialId ?? "").trim(),
    ],
  );
}

export async function readUserSeedBackup(userId: number): Promise<UserSeedBackup | null> {
  const pool = getPool();
  const row = (await pool.query(
    `SELECT wallet_address, encrypted_mnemonic, last_credential_id, updated_at
     FROM user_seed_backups
     WHERE user_id = $1
     LIMIT 1`,
    [userId],
  )).rows[0] as {
    wallet_address?: string;
    encrypted_mnemonic?: string;
    last_credential_id?: string;
    updated_at?: Date | string;
  } | undefined;
  if (!row) return null;

  const mnemonic = decryptSeedMnemonicForUser(userId, String(row.encrypted_mnemonic ?? ""));
  if (!mnemonic) return null;

  return {
    walletAddress: String(row.wallet_address ?? "").trim(),
    mnemonic,
    lastCredentialId: String(row.last_credential_id ?? "").trim(),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
  };
}

export async function readUserSeedBackupMeta(userId: number): Promise<UserSeedBackupMeta | null> {
  const pool = getPool();
  const row = (await pool.query(
    `SELECT wallet_address, last_credential_id, updated_at
     FROM user_seed_backups
     WHERE user_id = $1
     LIMIT 1`,
    [userId],
  )).rows[0] as {
    wallet_address?: string;
    last_credential_id?: string;
    updated_at?: Date | string;
  } | undefined;
  if (!row) return null;

  return {
    walletAddress: String(row.wallet_address ?? "").trim(),
    lastCredentialId: String(row.last_credential_id ?? "").trim(),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
  };
}
