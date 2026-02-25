import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAuthAction } from "@/lib/routeAuth";
import { getEnv } from "@/lib/env";
import { inferCardanoNetworkFromBlockfrost, isCardanoAddress } from "@/lib/cardanoAddress";
import { consumeRateLimitDistributed } from "@/lib/rateLimit";
import { createWithdrawIntent } from "@/lib/withdrawIntent";

export const dynamic = "force-dynamic";
const TOKEN_OUTPUT_MIN_ADA_LOVELACE = 1_500_000n;
const TX_SIZE_ESTIMATE_BYTES = 900n;
const TX_SAFETY_BUFFER_LOVELACE = 150_000n;

type AddressAmount = { unit: string; quantity: string };
type BlockfrostUtxoRow = {
  tx_hash: string;
  output_index: number;
  amount: AddressAmount[];
};

function parseLybiAmountToRaw(input: string, decimals = 6): bigint | null {
  const v = input.trim();
  if (!/^\d+(\.\d+)?$/.test(v)) return null;
  const [intPartRaw, fracRaw = ""] = v.split(".");
  const frac = fracRaw.slice(0, decimals).padEnd(decimals, "0");
  try {
    return BigInt(intPartRaw) * (BigInt(10) ** BigInt(decimals)) + BigInt(frac || "0");
  } catch {
    return null;
  }
}

function parsePositiveBigInt(input: unknown): bigint | null {
  const raw = String(input ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  try {
    const parsed = BigInt(raw);
    if (parsed <= 0n) return null;
    return parsed;
  } catch {
    return null;
  }
}

function normalizeCoinsPerUtxoByte(protocol: Record<string, unknown>): string {
  const coinsPerSize = parsePositiveBigInt(protocol.coins_per_utxo_size);
  if (coinsPerSize) return coinsPerSize.toString();

  const coinsPerByte = parsePositiveBigInt(protocol.coins_per_utxo_byte);
  if (coinsPerByte) return coinsPerByte.toString();

  const coinsPerWord = parsePositiveBigInt(protocol.coins_per_utxo_word);
  if (coinsPerWord) {
    const converted = coinsPerWord / 8n;
    if (converted > 0n) return converted.toString();
  }

  return "4310";
}

async function fetchBlockfrost(
  baseUrl: string,
  projectId: string,
  path: string,
  timeoutMs = 9000,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(`${baseUrl}${path}`, {
      method: "GET",
      cache: "no-store",
      headers: { project_id: projectId },
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;
  const limiter = await consumeRateLimitDistributed(`withdraw-context:${Number(auth.auth.uid)}`, {
    max: 40,
    windowMs: 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_requests" }, { status: 429 });
  }

  const body = await readBody(req);
  const toAddress = String(body.toAddress ?? "").trim();
  const amountLybi = String(body.amountLybi ?? "").trim();

  const amountRaw = parseLybiAmountToRaw(amountLybi, 6);
  if (!amountRaw || amountRaw <= 0n) {
    return NextResponse.json({ error: "invalid_lybi_amount" }, { status: 400 });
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
  if (!walletAddress) {
    return NextResponse.json({ error: "wallet_not_found" }, { status: 400 });
  }

  const env = getEnv();
  const baseUrl = env.BLOCKFROST_BASE_URL;
  const projectId = env.BLOCKFROST_PROJECT_ID;
  const expectedNetwork = inferCardanoNetworkFromBlockfrost(baseUrl) ?? "mainnet";

  if (!isCardanoAddress(walletAddress, expectedNetwork)) {
    return NextResponse.json({ error: "invalid_source_wallet_network" }, { status: 400 });
  }
  if (!isCardanoAddress(toAddress, expectedNetwork)) {
    return NextResponse.json({ error: "invalid_destination_address" }, { status: 400 });
  }

  const [latestBlockRes, paramsRes] = await Promise.all([
    fetchBlockfrost(baseUrl, projectId, "/blocks/latest").catch(() => null),
    fetchBlockfrost(baseUrl, projectId, "/epochs/latest/parameters").catch(() => null),
  ]);
  if (!latestBlockRes?.ok || !paramsRes?.ok) {
    return NextResponse.json({ error: "blockfrost_unavailable" }, { status: 502 });
  }

  const latestBlock = await latestBlockRes.json().catch(() => null) as { slot?: number } | null;
  const protocol = await paramsRes.json().catch(() => null) as Record<string, unknown> | null;
  if (!latestBlock || !Number.isFinite(Number(latestBlock.slot)) || !protocol) {
    return NextResponse.json({ error: "blockfrost_invalid_payload" }, { status: 502 });
  }

  const utxos: BlockfrostUtxoRow[] = [];
  for (let page = 1; page <= 5; page += 1) {
    const utxoRes = await fetchBlockfrost(
      baseUrl,
      projectId,
      `/addresses/${walletAddress}/utxos?order=desc&count=100&page=${page}`,
    ).catch(() => null);
    if (!utxoRes?.ok) break;
    const rows = await utxoRes.json().catch(() => []) as BlockfrostUtxoRow[];
    if (!Array.isArray(rows) || rows.length === 0) break;
    utxos.push(...rows);
    if (rows.length < 100) break;
  }
  if (!utxos.length) {
    return NextResponse.json({ error: "wallet_has_no_utxos" }, { status: 400 });
  }

  let availableLybi = 0n;
  let availableAdaLovelace = 0n;
  for (const utxo of utxos) {
    const adaHit = (utxo.amount ?? []).find((a) => a.unit === "lovelace");
    if (adaHit?.quantity) {
      try {
        availableAdaLovelace += BigInt(adaHit.quantity);
      } catch {
        // ignore malformed quantity
      }
    }
    const hit = (utxo.amount ?? []).find((a) => a.unit === env.LYBI_ASSET_UNIT);
    if (!hit?.quantity) continue;
    try {
      availableLybi += BigInt(hit.quantity);
    } catch {
      // ignore malformed quantity
    }
  }

  if (availableLybi < amountRaw) {
    return NextResponse.json(
      {
        error: "insufficient_lybi_balance",
        availableRaw: availableLybi.toString(),
        requiredRaw: amountRaw.toString(),
      },
      { status: 400 },
    );
  }

  const minFeeA = BigInt(String(protocol.min_fee_a ?? "44"));
  const minFeeB = BigInt(String(protocol.min_fee_b ?? "155381"));
  const estimatedFee = minFeeA * TX_SIZE_ESTIMATE_BYTES + minFeeB;
  const requiredAdaLovelace =
    TOKEN_OUTPUT_MIN_ADA_LOVELACE + estimatedFee + TX_SAFETY_BUFFER_LOVELACE;
  if (availableAdaLovelace < requiredAdaLovelace) {
    return NextResponse.json(
      {
        error: "insufficient_ada_for_fees",
        availableAdaLovelace: availableAdaLovelace.toString(),
        requiredAdaLovelace: requiredAdaLovelace.toString(),
      },
      { status: 400 },
    );
  }

  const coinsPerUtxoByte = normalizeCoinsPerUtxoByte(protocol);
  const intentId = await createWithdrawIntent({
    userId: Number(auth.auth.uid),
    walletAddress,
    toAddress,
    amountRaw: amountRaw.toString(),
    network: expectedNetwork,
  }).catch(() => "");
  if (!intentId) {
    return NextResponse.json({ error: "withdraw_intent_create_failed" }, { status: 500 });
  }

  return NextResponse.json({
    intentId,
    walletAddress,
    toAddress,
    lybiAssetUnit: env.LYBI_ASSET_UNIT,
    lybiDecimals: 6,
    amountRaw: amountRaw.toString(),
    availableRaw: availableLybi.toString(),
    availableAdaLovelace: availableAdaLovelace.toString(),
    requiredAdaLovelace: requiredAdaLovelace.toString(),
    ttl: String(Number(latestBlock.slot) + 3600),
    protocol: {
      minFeeA: String(protocol.min_fee_a ?? "44"),
      minFeeB: String(protocol.min_fee_b ?? "155381"),
      keyDeposit: String(protocol.key_deposit ?? "2000000"),
      poolDeposit: String(protocol.pool_deposit ?? "500000000"),
      maxTxSize: Number(protocol.max_tx_size ?? 16384),
      maxValueSize: Number(protocol.max_val_size ?? 5000),
      coinsPerUtxoByte,
    },
    utxos: utxos.map((u) => ({
      txHash: u.tx_hash,
      outputIndex: Number(u.output_index),
      amounts: Array.isArray(u.amount) ? u.amount : [],
    })),
  });
}
