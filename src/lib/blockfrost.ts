import { getEnv } from "./env";
import { getDailyCache, getLatestCache, setDailyCache } from "./dailyCache";

export type AddressAmount = { unit: string; quantity: string };
type AttemptPayload = { status: "success" | "failed"; asOf: string; reason?: string };
type AddressTxRow = { tx_hash: string; block_time?: number };
type TxUtxo = {
  inputs?: Array<{
    address: string;
    amount: Array<{ unit: string; quantity: string }>;
  }>;
  outputs?: Array<{
    address: string;
    amount: Array<{ unit: string; quantity: string }>;
  }>;
};
export type FirstLybiDeposit = {
  txHash: string;
  blockTimeIso: string | null;
  amountRaw: string;
};
export type LybiWalletMovement = {
  txHash: string;
  blockTimeIso: string | null;
  deltaRaw: string;
};

const BLOCKFROST_TIMEOUT_MS = 8000;

async function fetchWithTimeout(url: string, projectId: string, timeoutMs = BLOCKFROST_TIMEOUT_MS): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers: { project_id: projectId },
      cache: "no-store",
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function getAddressAmounts(
  address: string,
  opts?: { forceRefresh?: boolean },
): Promise<AddressAmount[]> {
  const cacheKey = `blockfrost:address-amounts:${address}`;
  const attemptKey = `${cacheKey}:attempt`;
  const forceRefresh = Boolean(opts?.forceRefresh);
  if (!forceRefresh) {
    try {
      const cached = await getDailyCache<AddressAmount[]>(cacheKey);
      if (cached && Array.isArray(cached)) return cached;
    } catch {
      // ignore cache errors and fetch live
    }
  }

  let failedAttemptToday = false;
  if (!forceRefresh) {
    try {
      const attempt = await getDailyCache<AttemptPayload>(attemptKey);
      failedAttemptToday = attempt?.status === "failed";
    } catch {
      // ignore cache read errors and try live fetch
    }
    if (failedAttemptToday) {
      const latest = await getLatestCache<AddressAmount[]>(cacheKey).catch(() => null);
      if (latest?.payload && Array.isArray(latest.payload)) return latest.payload;
      throw new Error(`Blockfrost skipped for ${address} due to failed daily attempt`);
    }
  }

  try {
    const env = getEnv();
    const url = `${env.BLOCKFROST_BASE_URL}/addresses/${address}`;
    const res = await fetchWithTimeout(url, env.BLOCKFROST_PROJECT_ID);
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Blockfrost error (${res.status}): ${txt}`);
    }
    const data = (await res.json()) as { amount: AddressAmount[] };
    const amounts = data.amount ?? [];
    try {
      await setDailyCache(cacheKey, amounts);
      await setDailyCache<AttemptPayload>(attemptKey, {
        status: "success",
        asOf: new Date().toISOString(),
      });
    } catch {
      // ignore cache write failures
    }
    return amounts;
  } catch (err) {
    try {
      await setDailyCache<AttemptPayload>(attemptKey, {
        status: "failed",
        asOf: new Date().toISOString(),
        reason: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
      });
    } catch {
      // ignore cache write failures
    }
    try {
      const latest = await getLatestCache<AddressAmount[]>(cacheKey);
      if (latest?.payload && Array.isArray(latest.payload)) {
        return latest.payload;
      }
    } catch {
      // ignore cache read failures
    }
    throw err;
  }
}

export async function getLybiBalance(
  address: string,
  opts?: { forceRefresh?: boolean },
): Promise<bigint> {
  const snapshot = await getAddressBalanceSnapshot(address, opts);
  return snapshot.lybiRaw;
}

export async function getAddressBalanceSnapshot(
  address: string,
  opts?: { forceRefresh?: boolean },
): Promise<{
  lybiRaw: bigint;
  adaLovelace: bigint;
}> {
  const env = getEnv();
  const amounts = await getAddressAmounts(address, opts);
  const lybiHit = amounts.find((a) => a.unit === env.LYBI_ASSET_UNIT);
  const adaHit = amounts.find((a) => a.unit === "lovelace");
  let lybiRaw = BigInt(0);
  let adaLovelace = BigInt(0);
  try {
    lybiRaw = BigInt(lybiHit?.quantity ?? "0");
  } catch {
    lybiRaw = BigInt(0);
  }
  try {
    adaLovelace = BigInt(adaHit?.quantity ?? "0");
  } catch {
    adaLovelace = BigInt(0);
  }
  return { lybiRaw, adaLovelace };
}

export async function findFirstIncomingLybiDeposit(address: string): Promise<FirstLybiDeposit | null> {
  const env = getEnv();
  const lybiUnit = env.LYBI_ASSET_UNIT;
  const cacheKey = `blockfrost:first-lybi-deposit:${address}`;
  const attemptKey = `${cacheKey}:attempt`;

  const cachedToday = await getDailyCache<FirstLybiDeposit | null>(cacheKey).catch(() => null);
  if (cachedToday && typeof cachedToday.txHash === "string") return cachedToday;

  const failedAttemptToday = await getDailyCache<AttemptPayload>(attemptKey)
    .then((x) => x?.status === "failed")
    .catch(() => false);
  if (failedAttemptToday) {
    const latest = await getLatestCache<FirstLybiDeposit | null>(cacheKey).catch(() => null);
    if (latest?.payload && latest.payload.txHash) return latest.payload;
    return null;
  }

  const baseUrl = env.BLOCKFROST_BASE_URL;
  const projectId = env.BLOCKFROST_PROJECT_ID;
  let found: FirstLybiDeposit | null = null;

  try {
    // Scan oldest first to identify the first LYBI deposit with minimal requests.
    for (let page = 1; page <= 3; page += 1) {
      const txRes = await fetchWithTimeout(
        `${baseUrl}/addresses/${address}/transactions?order=asc&count=100&page=${page}`,
        projectId,
      );
      if (!txRes.ok) break;
      const txs = await txRes.json().catch(() => []) as AddressTxRow[];
      if (!Array.isArray(txs) || txs.length === 0) break;

      for (const tx of txs) {
        const hash = String(tx.tx_hash ?? "");
        if (!hash) continue;
        const utxoRes = await fetchWithTimeout(`${baseUrl}/txs/${hash}/utxos`, projectId);
        if (!utxoRes.ok) continue;
        const utxo = await utxoRes.json().catch(() => null) as TxUtxo | null;
        const outputs = utxo?.outputs ?? [];
        let qty = BigInt(0);
        for (const out of outputs) {
          if (out.address !== address) continue;
          const hit = out.amount?.find((a) => a.unit === lybiUnit);
          if (!hit) continue;
          try {
            qty += BigInt(hit.quantity ?? "0");
          } catch {
            // ignore malformed quantities
          }
        }
        if (qty > BigInt(0)) {
          found = {
            txHash: hash,
            blockTimeIso: tx.block_time ? new Date(tx.block_time * 1000).toISOString() : null,
            amountRaw: qty.toString(),
          };
          break;
        }
      }

      if (found || txs.length < 100) break;
    }

    await setDailyCache(cacheKey, found);
    await setDailyCache<AttemptPayload>(attemptKey, {
      status: "success",
      asOf: new Date().toISOString(),
      reason: found ? "found_first_deposit" : "not_found_in_scanned_window",
    });
    if (!found) {
      const latest = await getLatestCache<FirstLybiDeposit | null>(cacheKey).catch(() => null);
      if (latest?.payload && latest.payload.txHash) return latest.payload;
    }
    return found;
  } catch (err) {
    await setDailyCache<AttemptPayload>(attemptKey, {
      status: "failed",
      asOf: new Date().toISOString(),
      reason: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
    }).catch(() => undefined);
    const latest = await getLatestCache<FirstLybiDeposit | null>(cacheKey).catch(() => null);
    if (latest?.payload && latest.payload.txHash) return latest.payload;
    return null;
  }
}

function sumUnitByAddress(
  rows: Array<{ address: string; amount: Array<{ unit: string; quantity: string }> }> | undefined,
  address: string,
  unit: string,
): bigint {
  if (!Array.isArray(rows) || !rows.length) return BigInt(0);
  let total = BigInt(0);
  for (const row of rows) {
    if (!row || row.address !== address) continue;
    const hit = row.amount?.find((a) => a.unit === unit);
    if (!hit) continue;
    try {
      total += BigInt(hit.quantity ?? "0");
    } catch {
      // ignore malformed quantity
    }
  }
  return total;
}

export async function getDailyLybiWalletMovements(
  address: string,
  opts?: { forceRefresh?: boolean },
): Promise<LybiWalletMovement[]> {
  const env = getEnv();
  const lybiUnit = env.LYBI_ASSET_UNIT;
  const cacheKey = `blockfrost:lybi-wallet-movements:${address}`;
  const attemptKey = `${cacheKey}:attempt`;
  const forceRefresh = Boolean(opts?.forceRefresh);

  if (!forceRefresh) {
    const todayCached = await getDailyCache<LybiWalletMovement[]>(cacheKey).catch(() => null);
    if (todayCached && Array.isArray(todayCached)) return todayCached;
  }

  if (!forceRefresh) {
    const failedAttemptToday = await getDailyCache<AttemptPayload>(attemptKey)
      .then((x) => x?.status === "failed")
      .catch(() => false);
    if (failedAttemptToday) {
      const latest = await getLatestCache<LybiWalletMovement[]>(cacheKey).catch(() => null);
      if (latest?.payload && Array.isArray(latest.payload)) return latest.payload;
      return [];
    }
  }

  const baseUrl = env.BLOCKFROST_BASE_URL;
  const projectId = env.BLOCKFROST_PROJECT_ID;
  const out: LybiWalletMovement[] = [];

  try {
    const txRes = await fetchWithTimeout(
      `${baseUrl}/addresses/${address}/transactions?order=desc&count=50&page=1`,
      projectId,
    );
    if (!txRes.ok) {
      throw new Error(`tx_list_http_${txRes.status}`);
    }
    const txs = await txRes.json().catch(() => []) as AddressTxRow[];
    for (const tx of txs) {
      const hash = String(tx.tx_hash ?? "");
      if (!hash) continue;

      const utxoRes = await fetchWithTimeout(`${baseUrl}/txs/${hash}/utxos`, projectId);
      if (!utxoRes.ok) continue;
      const utxo = await utxoRes.json().catch(() => null) as TxUtxo | null;
      if (!utxo) continue;

      const inRaw = sumUnitByAddress(utxo.inputs, address, lybiUnit);
      const outRaw = sumUnitByAddress(utxo.outputs, address, lybiUnit);
      const delta = outRaw - inRaw;
      if (delta === BigInt(0)) continue;

      out.push({
        txHash: hash,
        blockTimeIso: tx.block_time ? new Date(tx.block_time * 1000).toISOString() : null,
        deltaRaw: delta.toString(),
      });
    }

    out.sort((a, b) => {
      const ta = a.blockTimeIso ? Date.parse(a.blockTimeIso) : 0;
      const tb = b.blockTimeIso ? Date.parse(b.blockTimeIso) : 0;
      return ta - tb;
    });

    await setDailyCache(cacheKey, out).catch(() => undefined);
    await setDailyCache<AttemptPayload>(attemptKey, {
      status: "success",
      asOf: new Date().toISOString(),
      reason: `movements:${out.length}`,
    }).catch(() => undefined);
    return out;
  } catch (err) {
    await setDailyCache<AttemptPayload>(attemptKey, {
      status: "failed",
      asOf: new Date().toISOString(),
      reason: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
    }).catch(() => undefined);
    const latest = await getLatestCache<LybiWalletMovement[]>(cacheKey).catch(() => null);
    if (latest?.payload && Array.isArray(latest.payload)) return latest.payload;
    return [];
  }
}
