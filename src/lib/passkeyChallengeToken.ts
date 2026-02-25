import crypto from "node:crypto";

const CHALLENGE_TOKEN_VERSION = 1;
const CHALLENGE_TOKEN_PURPOSE = "passkey_challenge";
const CHALLENGE_MAX_AGE_MS = 10 * 60 * 1000;
const CHALLENGE_MAX_CLOCK_SKEW_MS = 60 * 1000;

export type PasskeyChallengeFlow = "register" | "authenticate";

export type PasskeyChallengeSession = {
  flow: PasskeyChallengeFlow;
  challenge: string;
  challengeNonce: string;
  userId: number | null;
  rpID: string;
  origin: string;
  createdAt: string;
  signup?: {
    phone: string;
    name: string | null;
    username: string | null;
    referralCode: string | null;
    walletAddress: string;
  };
};

type ChallengeTokenPayload = PasskeyChallengeSession & {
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
    .update(`cashbridge-passkey-challenge-compat|${material || "default"}`, "utf8")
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
      console.warn("[passkey] PASSKEY_CHALLENGE_SECRET missing; using JWT_SECRET fallback for compatibility");
    }
    return Buffer.from(jwt, "utf8");
  }
  if (!warnedCompatFallback) {
    warnedCompatFallback = true;
    // eslint-disable-next-line no-console
    console.warn("[passkey] PASSKEY_CHALLENGE_SECRET/JWT_SECRET missing; using derived compatibility secret");
  }
  return deriveCompatibilitySecret();
}

function signPayload(payloadB64: string): string {
  return crypto
    .createHmac("sha256", getSecret())
    .update(payloadB64)
    .digest("base64url");
}

function normalizeUserId(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const asNumber = Number(value);
  return Number.isFinite(asNumber) ? asNumber : null;
}

function normalizeSignup(value: unknown): PasskeyChallengeSession["signup"] | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  return {
    phone: String(v.phone ?? "").trim(),
    name: v.name ? String(v.name) : null,
    username: v.username ? String(v.username) : null,
    referralCode: v.referralCode ? String(v.referralCode) : null,
    walletAddress: String(v.walletAddress ?? "").trim(),
  };
}

function isSessionShape(payload: ChallengeTokenPayload): boolean {
  if (payload.purpose !== CHALLENGE_TOKEN_PURPOSE) return false;
  if (payload.version !== CHALLENGE_TOKEN_VERSION) return false;
  if (payload.flow !== "register" && payload.flow !== "authenticate") return false;
  if (!payload.challenge || !payload.challengeNonce || !payload.rpID || !payload.origin || !payload.createdAt) return false;
  if (payload.userId !== null && !Number.isFinite(Number(payload.userId))) return false;
  return true;
}

function isFresh(createdAt: string): boolean {
  const createdAtMs = Date.parse(createdAt);
  if (!Number.isFinite(createdAtMs)) return false;
  const now = Date.now();
  if (createdAtMs > now + CHALLENGE_MAX_CLOCK_SKEW_MS) return false;
  return now - createdAtMs <= CHALLENGE_MAX_AGE_MS;
}

export function encodePasskeyChallenge(session: PasskeyChallengeSession): string {
  const payload: ChallengeTokenPayload = {
    ...session,
    userId: normalizeUserId(session.userId),
    signup: normalizeSignup(session.signup),
    purpose: CHALLENGE_TOKEN_PURPOSE,
    version: CHALLENGE_TOKEN_VERSION,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = signPayload(payloadB64);
  return `${payloadB64}.${sigB64}`;
}

export function decodePasskeyChallenge(token: string): PasskeyChallengeSession | null {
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

  let parsed: ChallengeTokenPayload;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as ChallengeTokenPayload;
  } catch {
    return null;
  }
  if (!isSessionShape(parsed)) return null;
  if (!isFresh(parsed.createdAt)) return null;

  return {
    flow: parsed.flow,
    challenge: String(parsed.challenge),
    challengeNonce: String(parsed.challengeNonce),
    userId: normalizeUserId(parsed.userId),
    rpID: String(parsed.rpID),
    origin: String(parsed.origin),
    createdAt: String(parsed.createdAt),
    signup: normalizeSignup(parsed.signup),
  };
}
