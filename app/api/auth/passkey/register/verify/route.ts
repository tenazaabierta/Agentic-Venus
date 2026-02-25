import { NextRequest, NextResponse } from "next/server";
import { verifyRegistrationResponse } from "@simplewebauthn/server";
import type { AuthenticatorTransportFuture, RegistrationResponseJSON } from "@simplewebauthn/types";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import {
  clearPasskeyChallenge,
  consumePasskeyChallengeNonce,
  readPasskeyChallenge,
  setPasskeyRestoreSession,
} from "@/lib/passkeys";
import { createToken, setAuthCookie } from "@/lib/auth";
import { recordAuthEvent } from "@/lib/authEvents";
import { hashPin } from "@/lib/crypto";
import { requireSameOrigin } from "@/lib/csrf";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";
import { PASSKEY_REQUIRE_USER_VERIFICATION } from "@/lib/passkeyPolicy";

export const dynamic = "force-dynamic";

function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9_.-]/g, "");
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
  const limiter = await consumeRateLimitDistributed(`passkey-register-verify:${ip}`, {
    max: 20,
    windowMs: 5 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }
  const body = await readBody(req) as unknown as RegistrationResponseJSON;
  const session = readPasskeyChallenge();
  if (!session || session.flow !== "register" || !session.signup || session.userId !== null) {
    return NextResponse.json({ error: "passkey_signup_session_missing" }, { status: 400 });
  }
  const nonceConsumed = await consumePasskeyChallengeNonce({
    nonce: session.challengeNonce,
    flow: "register",
    userId: null,
  }).catch(() => false);
  clearPasskeyChallenge();
  if (!nonceConsumed) {
    return NextResponse.json({ error: "passkey_session_replayed_or_expired" }, { status: 409 });
  }

  const verification = await verifyRegistrationResponse({
    response: body,
    expectedChallenge: session.challenge,
    expectedOrigin: session.origin,
    expectedRPID: session.rpID,
    requireUserVerification: PASSKEY_REQUIRE_USER_VERIFICATION,
    supportedAlgorithmIDs: [-7, -257],
  }).catch(() => null);

  if (!verification?.verified || !verification.registrationInfo) {
    return NextResponse.json({ error: "passkey_verification_failed" }, { status: 400 });
  }

  const credentialId = Buffer.from(verification.registrationInfo.credentialID).toString("base64url");
  const credentialPublicKey = Buffer.from(verification.registrationInfo.credentialPublicKey).toString("base64url");
  const transportsRaw = Array.isArray(body?.response?.transports) ? body.response.transports : [];
  const transports = transportsRaw
    .map((x) => String(x))
    .filter((x) => x.length > 0) as AuthenticatorTransportFuture[];

  const phone = String(session.signup.phone).trim();
  const name = session.signup.name ? String(session.signup.name).trim() : null;
  const username = session.signup.username ? normalizeUsername(String(session.signup.username)) : null;
  const referralCode = session.signup.referralCode ? String(session.signup.referralCode).trim() : null;
  const walletAddress = String(session.signup.walletAddress).trim();
  if (referralCode && referralCode === walletAddress) {
    return NextResponse.json({ error: "self_referral_not_allowed" }, { status: 400 });
  }

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const existingPhone = (await client.query(`SELECT 1 FROM users WHERE phone = $1 LIMIT 1`, [phone])).rows[0];
    if (existingPhone) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "phone_already_registered" }, { status: 409 });
    }

    if (username) {
      const existingUsername = (await client.query(
        `SELECT 1 FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1`,
        [username],
      )).rows[0];
      if (existingUsername) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "username_already_in_use" }, { status: 409 });
      }
    }

    let referrerId: number | null = null;
    if (!referralCode) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "invitation_required" }, { status: 400 });
    }
    const referrer = (await client.query(
      `SELECT u.id
       FROM wallets w
       JOIN users u ON u.id = w.user_id
       WHERE w.address = $1
       LIMIT 1`,
      [referralCode],
    )).rows[0];
    if (!referrer) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "invalid_referral_code" }, { status: 400 });
    }
    referrerId = Number(referrer.id);

    const created = (await client.query(
      `INSERT INTO users (phone, name, username, pin_hash, role, referred_by, pin_login_enabled)
       VALUES ($1, $2, $3, $4, 'USER', $5, FALSE)
       RETURNING id, phone, role`,
      [phone, name, username, hashPin(crypto.randomUUID()), referrerId],
    )).rows[0] as { id: number; phone: string; role: "USER" | "ADMIN" };
    const userId = Number(created.id);

    await client.query(
      `UPDATE users
       SET referral_code = COALESCE(NULLIF(referral_code, ''), $1)
       WHERE id = $2`,
      [`CB${userId}`, userId],
    );

    await client.query(
      `INSERT INTO wallets (user_id, address, type)
       VALUES ($1, $2, $3)`,
      [userId, walletAddress, "EMBEDDED_PASSKEY"],
    );

    await client.query(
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
        userId,
        credentialId,
        credentialPublicKey,
        Number(verification.registrationInfo.counter ?? 0),
        transports,
        verification.registrationInfo.credentialDeviceType ?? null,
        verification.registrationInfo.credentialBackedUp ?? null,
      ],
    );

    await client.query("COMMIT");
    const token = await createToken({ uid: userId, role: created.role, phone: created.phone });
    setAuthCookie(token);
    setPasskeyRestoreSession({
      userId,
      credentialId,
      createdAt: new Date().toISOString(),
    });
    await recordAuthEvent({
      req,
      method: "PASSKEY",
      succeeded: true,
      userId,
      identifier: credentialId,
    }).catch(() => undefined);

    return NextResponse.json({
      ok: true,
      redirectTo: "/dashboard",
      credentialId,
    });
  } catch (e: any) {
    await client.query("ROLLBACK");
    if (String(e?.code) === "23505") {
      if (String(e?.constraint || "").includes("username")) {
        return NextResponse.json({ error: "username_already_in_use" }, { status: 409 });
      }
      if (String(e?.constraint || "").includes("phone")) {
        return NextResponse.json({ error: "phone_already_registered" }, { status: 409 });
      }
    }
    throw e;
  } finally {
    client.release();
  }
}
