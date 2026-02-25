import { NextRequest, NextResponse } from "next/server";
import { validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { ensureSchema } from "@/lib/db";
import { readBody } from "@/lib/http";
import { isCardanoAddress } from "@/lib/cardanoAddress";
import { getPasskeyByCredential, readPasskeyRestoreSession } from "@/lib/passkeys";
import { upsertUserSeedBackup } from "@/lib/seedBackup";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";
import { requireAuthAction } from "@/lib/routeAuth";

export const dynamic = "force-dynamic";

function normalizeMnemonic(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;
  const userId = Number(auth.auth.uid);

  const ip = getClientIp(req);
  const limiter = await consumeRateLimitDistributed(`seed-backup-store:${userId}:${ip}`, {
    max: 20,
    windowMs: 5 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }

  const body = await readBody(req);
  const credentialId = String(body?.credentialId ?? "").trim();
  const walletAddress = String(body?.walletAddress ?? "").trim();
  const mnemonic = normalizeMnemonic(String(body?.mnemonic ?? ""));

  if (!credentialId) {
    return NextResponse.json({ error: "credential_missing" }, { status: 400 });
  }
  if (!walletAddress || !isCardanoAddress(walletAddress, "mainnet")) {
    return NextResponse.json({ error: "invalid_wallet_address" }, { status: 400 });
  }
  if (!mnemonic || !validateMnemonic(mnemonic, wordlist)) {
    return NextResponse.json({ error: "invalid_mnemonic" }, { status: 400 });
  }

  const passkey = await getPasskeyByCredential(credentialId, userId);
  if (!passkey) {
    return NextResponse.json({ error: "credential_not_found" }, { status: 404 });
  }

  const restoreSession = readPasskeyRestoreSession();
  if (
    !restoreSession
    || restoreSession.userId !== userId
    || restoreSession.credentialId !== credentialId
  ) {
    return NextResponse.json({ error: "passkey_reauth_required" }, { status: 403 });
  }

  await upsertUserSeedBackup({
    userId,
    walletAddress,
    mnemonic,
    credentialId,
  });

  return NextResponse.json({ ok: true });
}
