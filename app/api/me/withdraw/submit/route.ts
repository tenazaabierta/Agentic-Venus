import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAuthAction } from "@/lib/routeAuth";
import { getEnv } from "@/lib/env";
import { inferCardanoNetworkFromBlockfrost, isCardanoAddress } from "@/lib/cardanoAddress";
import { consumeRateLimitDistributed } from "@/lib/rateLimit";
import { decodeSignedWithdrawTxSummary, extractPaymentKeyHash } from "@/lib/withdrawTx";
import { consumeWithdrawIntent, markWithdrawIntentSubmitted, readWithdrawIntent } from "@/lib/withdrawIntent";
import { recordWithdrawSubmission, reconcileWithdrawByTxHash } from "@/lib/withdrawState";

export const dynamic = "force-dynamic";
const MAX_TX_CBOR_HEX_LEN = 120_000;

function isHex(value: string): boolean {
  return /^[0-9a-f]+$/i.test(value) && value.length % 2 === 0;
}

function normalizeAddress(value: string): string {
  return value.trim().toLowerCase();
}

async function submitTx(baseUrl: string, projectId: string, txHex: string): Promise<{ ok: true; txHash: string } | { ok: false; error: string; status: number }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(`${baseUrl}/tx/submit`, {
      method: "POST",
      cache: "no-store",
      headers: {
        project_id: projectId,
        "content-type": "application/cbor",
      },
      body: Buffer.from(txHex, "hex"),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return { ok: false, error: txt || `submit_http_${res.status}`, status: res.status };
    }
    const txHash = (await res.text().catch(() => "")).trim().replace(/^"|"$/g, "");
    if (!txHash) {
      return { ok: false, error: "empty_tx_hash", status: 502 };
    }
    return { ok: true, txHash };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "submit_failed",
      status: 502,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;
  // Financial transaction: tighter limit than general API endpoints.
  // 5 attempts/minute prevents brute-force intent recycling while covering
  // legitimate retry scenarios (network errors, submission failures).
  const limiter = await consumeRateLimitDistributed(`withdraw-submit:${Number(auth.auth.uid)}`, {
    max: 5,
    windowMs: 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_requests" }, { status: 429 });
  }

  const body = await readBody(req);
  const intentId = String(body.intentId ?? "").trim();
  const txCborHex = String(body.txCborHex ?? "").trim();
  const toAddress = String(body.toAddress ?? "").trim();
  const amountRaw = String(body.amountRaw ?? "").trim();
  if (!intentId) {
    return NextResponse.json({ error: "withdraw_intent_missing" }, { status: 400 });
  }
  if (!txCborHex || !isHex(txCborHex)) {
    return NextResponse.json({ error: "invalid_tx_cbor_hex" }, { status: 400 });
  }
  if (txCborHex.length > MAX_TX_CBOR_HEX_LEN) {
    return NextResponse.json({ error: "tx_too_large" }, { status: 400 });
  }
  if (!amountRaw || !/^\d+$/.test(amountRaw)) {
    return NextResponse.json({ error: "invalid_amount_raw" }, { status: 400 });
  }
  const requestedAmountRaw = BigInt(amountRaw);
  if (requestedAmountRaw <= 0n) {
    return NextResponse.json({ error: "invalid_amount_raw" }, { status: 400 });
  }

  const env = getEnv();
  const expectedNetwork = inferCardanoNetworkFromBlockfrost(env.BLOCKFROST_BASE_URL) ?? "mainnet";
  if (!isCardanoAddress(toAddress, expectedNetwork)) {
    return NextResponse.json({ error: "invalid_destination_address" }, { status: 400 });
  }

  const pool = getPool();
  const walletRow = (await pool.query(
    `SELECT address
     FROM wallets
     WHERE user_id = $1
     ORDER BY id DESC
     LIMIT 1`,
    [Number(auth.auth.uid)],
  )).rows[0] as { address?: string } | undefined;
  const walletAddress = String(walletRow?.address ?? "").trim();
  if (!walletAddress || !isCardanoAddress(walletAddress, expectedNetwork)) {
    return NextResponse.json({ error: "invalid_source_wallet" }, { status: 400 });
  }
  const intent = await consumeWithdrawIntent({
    intentId,
    userId: Number(auth.auth.uid),
    walletAddress,
    toAddress,
    amountRaw,
    network: expectedNetwork,
  }).catch(() => null);
  if (!intent) {
    const existingIntent = await readWithdrawIntent({
      intentId,
      userId: Number(auth.auth.uid),
    }).catch(() => null);
    if (existingIntent?.submittedTxHash) {
      const existingReconcile = await reconcileWithdrawByTxHash(existingIntent.submittedTxHash).catch(() => null);
      return NextResponse.json({
        ok: true,
        txHash: existingIntent.submittedTxHash,
        status: existingReconcile?.status ?? "SUBMITTED",
        confirmations: Number(existingReconcile?.confirmations ?? 0),
        reused: true,
      });
    }
    return NextResponse.json({ error: "withdraw_intent_invalid_or_consumed" }, { status: 409 });
  }

  const txSummary = await decodeSignedWithdrawTxSummary(txCborHex, env.LYBI_ASSET_UNIT);
  if (!txSummary) {
    return NextResponse.json({ error: "invalid_tx_cbor_hex" }, { status: 400 });
  }

  const txAmountToRecipient = txSummary.lybiByAddress.get(normalizeAddress(toAddress)) ?? 0n;
  if (txAmountToRecipient !== requestedAmountRaw) {
    return NextResponse.json(
      {
        error: "tx_amount_mismatch",
        expectedRaw: requestedAmountRaw.toString(),
        txRaw: txAmountToRecipient.toString(),
      },
      { status: 400 },
    );
  }

  const walletPaymentKeyHash = await extractPaymentKeyHash(walletAddress);
  if (!walletPaymentKeyHash || !txSummary.signerKeyHashes.has(walletPaymentKeyHash)) {
    return NextResponse.json({ error: "tx_not_signed_by_wallet" }, { status: 400 });
  }

  const submitted = await submitTx(env.BLOCKFROST_BASE_URL, env.BLOCKFROST_PROJECT_ID, txCborHex);
  if (!submitted.ok) {
    return NextResponse.json(
      { error: "withdraw_submit_failed" },
      { status: submitted.status },
    );
  }
  if (submitted.txHash.toLowerCase() !== txSummary.txHash) {
    return NextResponse.json({ error: "tx_hash_mismatch_after_submit" }, { status: 502 });
  }
  await markWithdrawIntentSubmitted(intentId, submitted.txHash).catch(() => undefined);
  await recordWithdrawSubmission({
    intentId,
    userId: Number(auth.auth.uid),
    walletAddress,
    toAddress,
    amountRaw,
    network: expectedNetwork,
    txHash: submitted.txHash,
  }).catch(() => undefined);
  const reconcile = await reconcileWithdrawByTxHash(submitted.txHash).catch(() => null);

  return NextResponse.json({
    ok: true,
    txHash: submitted.txHash,
    status: reconcile?.status ?? "SUBMITTED",
    confirmations: Number(reconcile?.confirmations ?? 0),
  });
}
