import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { readBody } from "@/lib/http";
import { requireAuthAction } from "@/lib/routeAuth";
import { getEnv } from "@/lib/env";
import { inferCardanoNetworkFromBlockfrost, isCardanoAddress } from "@/lib/cardanoAddress";
import { consumeRateLimitDistributed, getClientIp } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  await ensureSchema();
  const auth = await requireAuthAction(req);
  if (!auth.ok) return auth.res;
  const ip = getClientIp(req);
  const limiter = await consumeRateLimitDistributed(`me-wallet:${Number(auth.auth.uid)}:${ip}`, {
    max: 20,
    windowMs: 10 * 60 * 1000,
  });
  if (!limiter.allowed) {
    return NextResponse.json({ error: "too_many_requests" }, { status: 429 });
  }

  const body = await readBody(req);
  const address = String(body.address ?? "").trim();
  const typeRaw = String(body.type ?? "CIP30").trim().toUpperCase();
  const type = typeRaw.slice(0, 32) || "CIP30";
  const env = getEnv();
  const expectedNetwork = inferCardanoNetworkFromBlockfrost(env.BLOCKFROST_BASE_URL) ?? "mainnet";

  if (!isCardanoAddress(address, expectedNetwork)) {
    return NextResponse.json({ error: "invalid_wallet_address" }, { status: 400 });
  }

  const pool = getPool();
  const latest = (await pool.query(
    `SELECT id, address, type
     FROM wallets
     WHERE user_id = $1
     ORDER BY id DESC
     LIMIT 1`,
    [Number(auth.auth.uid)],
  )).rows[0] as { id: number; address: string; type: string } | undefined;

  if (latest && latest.address === address && String(latest.type || "").toUpperCase() === type) {
    return NextResponse.json({ ok: true, address, type, unchanged: true });
  }

  await pool.query(
    `INSERT INTO wallets (user_id, address, type)
     VALUES ($1, $2, $3)`,
    [Number(auth.auth.uid), address, type],
  );

  return NextResponse.json({ ok: true, address, type, unchanged: false });
}
