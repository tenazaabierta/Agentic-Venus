import { NextRequest, NextResponse } from "next/server";
import { generateRegistrationOptions } from "@simplewebauthn/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { createPasskeyChallengeNonce, getPasskeyRuntime, setPasskeyChallenge } from "@/lib/passkeys";
import { requireSameOrigin } from "@/lib/csrf";
import { getEnv } from "@/lib/env";
import { inferCardanoNetworkFromBlockfrost, isCardanoAddress } from "@/lib/cardanoAddress";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";
import { PASSKEY_USER_VERIFICATION } from "@/lib/passkeyPolicy";

export const dynamic = "force-dynamic";

function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9_.-]/g, "");
}

function generateAutoPhone(): string {
  return `pk_${Date.now()}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export async function POST(req: NextRequest) {
  const csrf = requireSameOrigin(req);
  if (!csrf.ok) return csrf.res;
  try {
    await ensureSchema();
  } catch {
    // Best-effort bootstrap. Continue with runtime validation/query flow.
  }
  const ip = getClientIp(req);
  const limiter = await consumeRateLimitDistributed(`passkey-register-options:${ip}`, {
    max: 20,
    windowMs: 5 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }
  const body = await readBody(req);

  const phoneInput = String(body.phone ?? "").trim();
  const name = String(body.name ?? "").trim() || null;
  const usernameRaw = String(body.username ?? "").trim();
  const username = usernameRaw ? normalizeUsername(usernameRaw) : null;
  const referralCode = String(body.referralCode ?? "").trim() || null;
  const walletAddress = String(body.walletAddress ?? "").trim();
  const env = getEnv();
  const expectedNetwork = inferCardanoNetworkFromBlockfrost(env.BLOCKFROST_BASE_URL) ?? "mainnet";

  if (usernameRaw && !username) {
    return NextResponse.json({ error: "invalid_username" }, { status: 400 });
  }
  if (!isCardanoAddress(walletAddress, expectedNetwork)) {
    return NextResponse.json({ error: "invalid_wallet_address" }, { status: 400 });
  }
  if (!referralCode) {
    return NextResponse.json({ error: "invitation_required" }, { status: 400 });
  }
  if (!isCardanoAddress(referralCode, expectedNetwork)) {
    return NextResponse.json({ error: "invalid_referral_code" }, { status: 400 });
  }
  if (referralCode === walletAddress) {
    return NextResponse.json({ error: "self_referral_not_allowed" }, { status: 400 });
  }

  const pool = getPool();

  let phone = phoneInput;
  if (!phone) {
    for (let i = 0; i < 5; i += 1) {
      const candidate = generateAutoPhone();
      const collision = (await pool.query(
        `SELECT 1 FROM users WHERE phone = $1 LIMIT 1`,
        [candidate],
      )).rows[0];
      if (!collision) {
        phone = candidate;
        break;
      }
    }
    if (!phone) {
      return NextResponse.json({ error: "could_not_allocate_user_identifier" }, { status: 500 });
    }
  } else {
    const existingPhone = (await pool.query(
      `SELECT 1 FROM users WHERE phone = $1 LIMIT 1`,
      [phone],
    )).rows[0];
    if (existingPhone) {
      return NextResponse.json({ error: "phone_already_registered" }, { status: 409 });
    }
  }

  if (username) {
    const existingUsername = (await pool.query(
      `SELECT 1 FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1`,
      [username],
    )).rows[0];
    if (existingUsername) {
      return NextResponse.json({ error: "username_already_in_use" }, { status: 409 });
    }
  }

  const referrer = (await pool.query(
    `SELECT u.id
     FROM wallets w
     JOIN users u ON u.id = w.user_id
     WHERE w.address = $1
     LIMIT 1`,
    [referralCode],
  )).rows[0];
  if (!referrer) {
    return NextResponse.json({ error: "invalid_referral_code" }, { status: 400 });
  }

  const { rpID, origin, rpName } = getPasskeyRuntime(req);
  const options = await generateRegistrationOptions({
    rpName,
    rpID,
    userID: crypto.randomUUID(),
    userName: username || phone,
    userDisplayName: name || username || phone,
    timeout: 60_000,
    attestationType: "none",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: PASSKEY_USER_VERIFICATION,
    },
    supportedAlgorithmIDs: [-7, -257],
  });
  const challengeNonce = await createPasskeyChallengeNonce({
    flow: "register",
    userId: null,
  }).catch(() => "");
  if (!challengeNonce) {
    return NextResponse.json({ error: "passkey_challenge_nonce_create_failed" }, { status: 500 });
  }

  setPasskeyChallenge({
    flow: "register",
    challenge: options.challenge,
    challengeNonce,
    userId: null,
    rpID,
    origin,
    createdAt: new Date().toISOString(),
    signup: {
      phone,
      name,
      username,
      referralCode,
      walletAddress,
    },
  });

  return NextResponse.json(options, {
    headers: { "Cache-Control": "no-store" },
  });
}
