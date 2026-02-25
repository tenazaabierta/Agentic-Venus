import { NextRequest, NextResponse } from "next/server";
import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import type { AuthenticationResponseJSON } from "@simplewebauthn/types";
import { ensureSchema } from "@/lib/db";
import { getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { createToken, setAuthCookie } from "@/lib/auth";
import { recordAuthEvent } from "@/lib/authEvents";
import { requireSameOrigin } from "@/lib/csrf";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";
import {
  consumePasskeyChallengeNonce,
  clearPasskeyChallenge,
  getPasskeyByCredential,
  getUserById,
  markPasskeyUsed,
  readPasskeyChallenge,
  setPasskeyRestoreSession,
} from "@/lib/passkeys";
import { PASSKEY_REQUIRE_USER_VERIFICATION } from "@/lib/passkeyPolicy";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const csrf = requireSameOrigin(req);
    if (!csrf.ok) return csrf.res;
    try {
      await ensureSchema();
    } catch {
      // Best-effort bootstrap. Do not fail login only because schema check timed out.
    }
    const ip = getClientIp(req);
    try {
      const limiter = await consumeRateLimitDistributed(`passkey-login-verify:${ip}`, {
        max: 30,
        windowMs: 5 * 60 * 1000,
      });
      if (!limiter.allowed) {
        return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
      }
    } catch {
      // Fail open if rate limiter persistence is degraded.
    }
    const body = await readBody(req) as unknown as AuthenticationResponseJSON;
    const session = readPasskeyChallenge();
    if (!session || session.flow !== "authenticate") {
      return NextResponse.json({ error: "passkey_session_missing" }, { status: 400 });
    }
    const nonceConsumed = await consumePasskeyChallengeNonce({
      nonce: session.challengeNonce,
      flow: "authenticate",
      userId: session.userId,
    }).catch(() => false);
    clearPasskeyChallenge();
    if (!nonceConsumed) {
      return NextResponse.json({ error: "passkey_session_replayed_or_expired" }, { status: 409 });
    }

    const credentialId = String(body?.id ?? body?.rawId ?? "").trim();
    if (!credentialId) {
      return NextResponse.json({ error: "credential_missing" }, { status: 400 });
    }

    const passkey = await getPasskeyByCredential(
      credentialId,
      session.userId !== null ? session.userId : undefined,
    );
    if (!passkey) {
      await recordAuthEvent({
        req,
        method: "PASSKEY",
        succeeded: false,
        identifier: credentialId,
        failureReason: "credential_not_found",
      }).catch(() => undefined);
      return NextResponse.json({ error: "credential_not_found" }, { status: 404 });
    }

    const verification = await verifyAuthenticationResponse({
      response: body,
      expectedChallenge: session.challenge,
      expectedOrigin: session.origin,
      expectedRPID: session.rpID,
      authenticator: {
        credentialID: Buffer.from(passkey.credentialId, "base64url"),
        credentialPublicKey: Buffer.from(passkey.credentialPublicKey, "base64url"),
        counter: passkey.counter,
        transports: passkey.transports,
      },
      requireUserVerification: PASSKEY_REQUIRE_USER_VERIFICATION,
    }).catch(() => null);

    if (!verification?.verified) {
      await recordAuthEvent({
        req,
        method: "PASSKEY",
        succeeded: false,
        userId: passkey.userId,
        identifier: credentialId,
        failureReason: "passkey_verification_failed",
      }).catch(() => undefined);
      return NextResponse.json({ error: "passkey_verification_failed" }, { status: 401 });
    }

    const user = await getUserById(passkey.userId);
    if (!user) {
      await recordAuthEvent({
        req,
        method: "PASSKEY",
        succeeded: false,
        userId: passkey.userId,
        identifier: credentialId,
        failureReason: "user_not_found",
      }).catch(() => undefined);
      return NextResponse.json({ error: "user_not_found" }, { status: 404 });
    }

    await markPasskeyUsed(passkey.id, verification.authenticationInfo.newCounter).catch(() => undefined);
    const token = await createToken({ uid: user.id, role: user.role, phone: user.phone });
    setAuthCookie(token);
    setPasskeyRestoreSession({
      userId: user.id,
      credentialId: passkey.credentialId,
      createdAt: new Date().toISOString(),
    });
    await recordAuthEvent({
      req,
      method: "PASSKEY",
      succeeded: true,
      userId: user.id,
      identifier: credentialId,
    }).catch(() => undefined);

    const pool = getPool();
    const walletRow = (await pool.query(
      `SELECT EXISTS (
         SELECT 1
         FROM wallets w
         WHERE w.user_id = $1
       ) AS has_wallet`,
      [user.id],
    )).rows[0] as { has_wallet?: boolean } | undefined;
    const hasWallet = Boolean(walletRow?.has_wallet);
    const redirectTo = user.role === "ADMIN" ? "/admin" : (hasWallet ? "/dashboard" : "/dashboard");
    return NextResponse.json({ ok: true, redirectTo, credentialId: passkey.credentialId });
  } catch {
    return NextResponse.json({ error: "passkey_login_verify_failed" }, { status: 503 });
  }
}
