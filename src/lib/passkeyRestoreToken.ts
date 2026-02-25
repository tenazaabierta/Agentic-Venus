import crypto from "node:crypto";

const RESTORE_TOKEN_VERSION = 1;
const RESTORE_TOKEN_PURPOSE = "passkey_seed_restore";
const RESTORE_MAX_AGE_MS = 3 * 60 * 1000;
const RESTORE_MAX_CLOCK_SKEW_MS = 60 * 1000;

export type PasskeyRestoreSession = {
  userId: number;
  credentialId: string;
  createdAt: string;
};

type RestoreTokenPayload = PasskeyRestoreSession & {
  purpose: string;
  version: number;
};

let warnedJwtFallback = false;
let warnedCompatFallback = false;

function deriveCompatibilitySecret(): Buffer {
  const material = [
    process.env.JWT_SECRET?.trim() ?? "",
    process.env.ADMIN_SETUP_KEY?.trim() ?? "",
    process.env.DATABASE_URL?.trim() ?? "",
    process.env.BLOCKFROST_PROJECT_ID?.trim() ?? "",
    process.env.APP_ORIGIN?.trim() ?? "",
  ].join("|");
  return crypto
    .createHash("sha256")
    .update(`cashbridge-passkey-restore-compat|${material || "default"}`, "utf8")
    .digest();
}

function getSecret(): Buffer {
  const dedicated = process.env.PASSKEY_CHALLENGE_SECRET?.trim() ?? "";
  if (dedicated.length >= 32) {
    return Buffer.from(dedicated, "utf8");
  }

  const jwt = process.env.JWT_SECRET?.trim() ?? "";
  if (jwt.length >= 32) {
    if (!warnedJwtFallback) {
      warnedJwtFallback = true;
      // eslint-disable-next-line no-console
      console.warn("[passkey] PASSKEY_CHALLENGE_SECRET missing; using JWT_SECRET fallback for restore token compatibility");
    }
    return Buffer.from(jwt, "utf8");
  }

  if (!warnedCompatFallback) {
    warnedCompatFallback = true;
    // eslint-disable-next-line no-console
    console.warn("[passkey] PASSKEY_CHALLENGE_SECRET/JWT_SECRET missing; using derived restore compatibility secret");
  }
  return deriveCompatibilitySecret();
}

function signPayload(payloadB64: string): string {
  return crypto
    .createHmac("sha256", getSecret())
    .update(payloadB64)
    .digest("base64url");
}

function normalizeCredentialId(value: unknown): string {
  return String(value ?? "").trim();
}

function normalizeUserId(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function isFresh(createdAt: string): boolean {
  const createdAtMs = Date.parse(createdAt);
  if (!Number.isFinite(createdAtMs)) return false;
  const now = Date.now();
  if (createdAtMs > now + RESTORE_MAX_CLOCK_SKEW_MS) return false;
  return now - createdAtMs <= RESTORE_MAX_AGE_MS;
}

function isPayloadShape(payload: RestoreTokenPayload): boolean {
  if (payload.purpose !== RESTORE_TOKEN_PURPOSE) return false;
  if (payload.version !== RESTORE_TOKEN_VERSION) return false;
  if (!Number.isFinite(Number(payload.userId)) || Number(payload.userId) <= 0) return false;
  if (!payload.credentialId) return false;
  if (!payload.createdAt) return false;
  return true;
}

export function encodePasskeyRestoreSession(session: PasskeyRestoreSession): string {
  const payload: RestoreTokenPayload = {
    userId: normalizeUserId(session.userId),
    credentialId: normalizeCredentialId(session.credentialId),
    createdAt: String(session.createdAt),
    purpose: RESTORE_TOKEN_PURPOSE,
    version: RESTORE_TOKEN_VERSION,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = signPayload(payloadB64);
  return `${payloadB64}.${sigB64}`;
}

export function decodePasskeyRestoreSession(token: string): PasskeyRestoreSession | null {
  const raw = String(token ?? "").trim();
  if (!raw || !raw.includes(".")) return null;
  const parts = raw.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSigB64 = signPayload(payloadB64);
  const expectedSig = Buffer.from(expectedSigB64, "base64url");
  const receivedSig = Buffer.from(sigB64, "base64url");
  if (expectedSig.length !== receivedSig.length) return null;
  if (!crypto.timingSafeEqual(expectedSig, receivedSig)) return null;

  let payload: RestoreTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as RestoreTokenPayload;
  } catch {
    return null;
  }
  if (!isPayloadShape(payload)) return null;
  if (!isFresh(payload.createdAt)) return null;

  return {
    userId: normalizeUserId(payload.userId),
    credentialId: normalizeCredentialId(payload.credentialId),
    createdAt: String(payload.createdAt),
  };
}
