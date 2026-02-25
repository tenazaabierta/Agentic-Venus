import { NextRequest, NextResponse } from "next/server";
import { verifyRegistrationResponse } from "@simplewebauthn/server";
import type { AuthenticatorTransportFuture, RegistrationResponseJSON } from "@simplewebauthn/types";
import { ensureSchema } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAuthAction } from "@/lib/routeAuth";
import {
  clearPasskeyChallenge,
  consumePasskeyChallengeNonce,
  countUserPasskeys,
  readPasskeyChallenge,
  upsertUserPasskey,
} from "@/lib/passkeys";
import { PASSKEY_REQUIRE_USER_VERIFICATION } from "@/lib/passkeyPolicy";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;

  const body = await readBody(req) as unknown as RegistrationResponseJSON;
  const session = readPasskeyChallenge();
  if (!session || session.flow !== "register") {
    return NextResponse.json({ error: "passkey_session_missing" }, { status: 400 });
  }
  if (session.userId !== Number(auth.auth.uid)) {
    return NextResponse.json({ error: "passkey_session_user_mismatch" }, { status: 403 });
  }
  const nonceConsumed = await consumePasskeyChallengeNonce({
    nonce: session.challengeNonce,
    flow: "register",
    userId: Number(auth.auth.uid),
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

  const info = verification.registrationInfo;
  const credentialId = Buffer.from(info.credentialID).toString("base64url");
  const credentialPublicKey = Buffer.from(info.credentialPublicKey).toString("base64url");
  const transportsRaw = Array.isArray(body?.response?.transports) ? body.response.transports : [];
  const transports = transportsRaw
    .map((x) => String(x))
    .filter((x) => x.length > 0) as AuthenticatorTransportFuture[];

  await upsertUserPasskey({
    userId: Number(auth.auth.uid),
    credentialId,
    credentialPublicKey,
    counter: Number(info.counter ?? 0),
    transports,
    deviceType: info.credentialDeviceType ?? null,
    backedUp: info.credentialBackedUp ?? null,
  });

  const count = await countUserPasskeys(Number(auth.auth.uid));
  return NextResponse.json({ ok: true, count });
}
