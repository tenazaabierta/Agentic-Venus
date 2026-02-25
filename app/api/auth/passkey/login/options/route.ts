import { NextRequest, NextResponse } from "next/server";
import { generateAuthenticationOptions } from "@simplewebauthn/server";
import { ensureSchema } from "@/lib/db";
import { readBody } from "@/lib/http";
import {
  createPasskeyChallengeNonce,
  findUserByIdentifier,
  getPasskeyRuntime,
  listUserPasskeys,
  setPasskeyChallenge,
} from "@/lib/passkeys";
import { requireSameOrigin } from "@/lib/csrf";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";
import { PASSKEY_USER_VERIFICATION } from "@/lib/passkeyPolicy";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const csrf = requireSameOrigin(req);
    if (!csrf.ok) return csrf.res;
    try {
      await ensureSchema();
    } catch {
      // Best-effort bootstrap. Existing schemas should continue to work even if DDL check times out.
    }
    const body = await readBody(req);
    const identifier = String(body.identifier ?? "").trim();
    const ip = getClientIp(req);
    try {
      const limiter = await consumeRateLimitDistributed(`passkey-login-options:${ip}:${identifier.toLowerCase() || "anonymous"}`, {
        max: 25,
        windowMs: 5 * 60 * 1000,
      });
      if (!limiter.allowed) {
        return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
      }
    } catch {
      // Fail open for availability if distributed rate limiter storage is temporarily unavailable.
    }
    const user = identifier ? await findUserByIdentifier(identifier).catch(() => null) : null;
    const passkeys = user ? await listUserPasskeys(user.id).catch(() => []) : [];

    const { rpID, origin } = getPasskeyRuntime(req);
    const allowCredentials = passkeys.length > 0
      ? passkeys.map((pk) => ({
        type: "public-key" as const,
        id: Buffer.from(pk.credentialId, "base64url"),
        transports: pk.transports,
      }))
      : undefined;
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: PASSKEY_USER_VERIFICATION,
      timeout: 60_000,
      allowCredentials,
    });
    const challengeNonce = await createPasskeyChallengeNonce({
      flow: "authenticate",
      userId: user ? user.id : null,
    }).catch(() => "");
    if (!challengeNonce) {
      return NextResponse.json({ error: "passkey_challenge_nonce_create_failed" }, { status: 500 });
    }

    setPasskeyChallenge({
      flow: "authenticate",
      challenge: options.challenge,
      challengeNonce,
      userId: user ? user.id : null,
      rpID,
      origin,
      createdAt: new Date().toISOString(),
    });

    return NextResponse.json(options, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error(
      "[passkey-login-options] failed:",
      err instanceof Error ? err.message : String(err),
    );
    return NextResponse.json({ error: "passkey_login_options_failed" }, { status: 503 });
  }
}
