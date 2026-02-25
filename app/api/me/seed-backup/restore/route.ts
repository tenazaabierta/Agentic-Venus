import { NextRequest, NextResponse } from "next/server";
import { ensureSchema } from "@/lib/db";
import { readBody } from "@/lib/http";
import { isCardanoAddress } from "@/lib/cardanoAddress";
import { getPasskeyByCredential, readPasskeyRestoreSession } from "@/lib/passkeys";
import { readUserSeedBackupMeta } from "@/lib/seedBackup";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";
import { requireAuthAction } from "@/lib/routeAuth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;
  const userId = Number(auth.auth.uid);

  const ip = getClientIp(req);
  const limiter = await consumeRateLimitDistributed(`seed-backup-restore:${userId}:${ip}`, {
    max: 30,
    windowMs: 5 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }

  const body = await readBody(req);
  const credentialId = String(body?.credentialId ?? "").trim();
  if (!credentialId) {
    return NextResponse.json({ error: "credential_missing" }, { status: 400 });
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

  const backup = await readUserSeedBackupMeta(userId);
  if (!backup) {
    return NextResponse.json({ error: "seed_backup_not_found" }, { status: 404 });
  }
  if (!isCardanoAddress(backup.walletAddress, "mainnet")) {
    return NextResponse.json({ error: "seed_backup_invalid_wallet" }, { status: 409 });
  }

  return NextResponse.json({
    ok: true,
    walletAddress: backup.walletAddress,
    hasBackup: true,
    recoverRequired: true,
    updatedAt: backup.updatedAt,
  }, {
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  });
}
