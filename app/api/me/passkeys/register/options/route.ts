import { NextRequest, NextResponse } from "next/server";
import { generateRegistrationOptions } from "@simplewebauthn/server";
import { ensureSchema } from "@/lib/db";
import { requireAuthAction } from "@/lib/routeAuth";
import {
  createPasskeyChallengeNonce,
  getPasskeyRuntime,
  getUserById,
  listUserPasskeys,
  setPasskeyChallenge,
} from "@/lib/passkeys";
import { PASSKEY_USER_VERIFICATION } from "@/lib/passkeyPolicy";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;

  const user = await getUserById(Number(auth.auth.uid));
  if (!user) {
    return NextResponse.json({ error: "user_not_found" }, { status: 404 });
  }

  const passkeys = await listUserPasskeys(user.id);
  const { rpID, origin, rpName } = getPasskeyRuntime(req);

  const options = await generateRegistrationOptions({
    rpName,
    rpID,
    userID: String(user.id),
    userName: user.username || user.phone,
    userDisplayName: user.name || user.username || user.phone,
    timeout: 60_000,
    attestationType: "none",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: PASSKEY_USER_VERIFICATION,
    },
    excludeCredentials: passkeys.map((pk) => ({
      type: "public-key",
      id: Buffer.from(pk.credentialId, "base64url"),
      transports: pk.transports,
    })),
    supportedAlgorithmIDs: [-7, -257],
  });
  const challengeNonce = await createPasskeyChallengeNonce({
    flow: "register",
    userId: user.id,
  }).catch(() => "");
  if (!challengeNonce) {
    return NextResponse.json({ error: "passkey_challenge_nonce_create_failed" }, { status: 500 });
  }

  setPasskeyChallenge({
    flow: "register",
    challenge: options.challenge,
    challengeNonce,
    userId: user.id,
    rpID,
    origin,
    createdAt: new Date().toISOString(),
  });

  return NextResponse.json(options, {
    headers: { "Cache-Control": "no-store" },
  });
}
