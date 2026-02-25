import { NextResponse } from "next/server";
import { getDailyCache, getLatestCache, setDailyCache } from "@/lib/dailyCache";
import { getDailyEstimatedLybiApr } from "@/lib/lybiApr";

export const dynamic = "force-dynamic";

type Slice = { symbol: string; label: string; percent: number; aprAnnual: number | null };
type AddressAmount = { unit: string; quantity: string };
type MarketRow = {
  exchangeRate: number;
  price: number;
  receiptDecimals: number;
};

const LIQWID_GQL_URL = "https://v2.api.liqwid.finance/graphql";
const TRUSTED_SOURCE = "Liqwid v2 (exchangeRate * oracle price) + Blockfrost holdings";
const TRUSTED_CACHE_KEY = "blockfrost:lybi-composition:trusted";
const ATTEMPT_CACHE_KEY = "blockfrost:lybi-composition:attempt";
const RESPONSE_HEADERS = {
  "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
};
const LYBI_UNIT_DEFAULT =
  "99bd60b03112617ef3b4a6f8339ccbf882e9c043bd3277df64e0e3dc4c6971776964205969656c642d42656172696e6720496e646578";

const COMPONENTS: Array<{ unit: string; symbol: string; label: string }> = [
  { unit: "6df63e2fdde8b2c3b3396265b0cc824aa4fb999396b1c154280f6b0c", symbol: "qDJED", label: "qDJED" },
  { unit: "d15c36d6dec655677acb3318294f116ce01d8d9def3cc54cdd78909b", symbol: "qiUSD", label: "qiUSD" },
  { unit: "9e00df0615de0a7b121a7f961d43e23165b8e81b64786c6eb708d370", symbol: "qUSDM", label: "qUSDM" },
  { unit: "aa280c98c5b07fdfc8d7a93fb5ba84510b421388e4a18e16efa8eb5f", symbol: "qUSDA", label: "qUSDA" },
];

const DEFAULT_COMPOSITION: Slice[] = [
  { symbol: "qDJED", label: "qDJED", percent: 25, aprAnnual: null },
  { symbol: "qiUSD", label: "qiUSD", percent: 25, aprAnnual: null },
  { symbol: "qUSDM", label: "qUSDM", percent: 25, aprAnnual: null },
  { symbol: "qUSDA", label: "qUSDA", percent: 25, aprAnnual: null },
];

let cachedHoldingsAddress: string | null = null;
let cachedTrustedSlices: Slice[] | null = null;
let cachedTrustedAt: string | null = null;
type TrustedPayload = {
  asOf: string;
  source: string;
  holdingsAddress: string | null;
  slices: Slice[];
};
type AttemptPayload = {
  status: "success" | "failed";
  asOf: string;
  reason?: string;
};
type CompositionResponse = {
  asOf: string;
  source: string;
  holdingsAddress: string | null;
  slices: Slice[];
  status: "trusted" | "fallback_latest" | "fallback_static";
  reasonCode: string | null;
  lastTrustedAsOf: string | null;
};

function nowIso(): string {
  return new Date().toISOString();
}

function toNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function normalizeSlices(raw: unknown): Slice[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((slice: any) => ({
    symbol: String(slice?.symbol ?? ""),
    label: String(slice?.label ?? ""),
    percent: Math.max(0, toNum(slice?.percent)),
    aprAnnual:
      slice?.aprAnnual === null || slice?.aprAnnual === undefined || !Number.isFinite(Number(slice?.aprAnnual))
        ? null
        : Math.max(0, Number(slice.aprAnnual)),
  })).filter((slice) => slice.symbol && slice.label && slice.percent > 0);
}

function trustedResponse(payload: TrustedPayload): CompositionResponse {
  return {
    asOf: payload.asOf,
    source: payload.source,
    holdingsAddress: payload.holdingsAddress,
    slices: normalizeSlices(payload.slices),
    status: "trusted",
    reasonCode: null,
    lastTrustedAsOf: payload.asOf,
  };
}

function latestFallbackResponse(payload: TrustedPayload, reasonCode: string): CompositionResponse {
  return {
    asOf: payload.asOf,
    source: payload.source,
    holdingsAddress: payload.holdingsAddress,
    slices: normalizeSlices(payload.slices),
    status: "fallback_latest",
    reasonCode,
    lastTrustedAsOf: payload.asOf,
  };
}

function staticFallbackResponse(reasonCode: string, lastTrustedAsOf: string | null): CompositionResponse {
  return {
    asOf: nowIso(),
    source: "Static fallback",
    holdingsAddress: null,
    slices: DEFAULT_COMPOSITION,
    status: "fallback_static",
    reasonCode,
    lastTrustedAsOf,
  };
}

function respond(payload: CompositionResponse) {
  return NextResponse.json(payload, { headers: RESPONSE_HEADERS });
}

function isTrustedPayload(value: TrustedPayload | null | undefined): value is TrustedPayload {
  return Boolean(
    value &&
    value.source === TRUSTED_SOURCE &&
    normalizeSlices(value.slices).length > 0,
  );
}

async function getLatestTrustedPayload(): Promise<TrustedPayload | null> {
  try {
    const latest = await getLatestCache<TrustedPayload>(TRUSTED_CACHE_KEY);
    if (!isTrustedPayload(latest?.payload)) return null;
    return latest.payload;
  } catch {
    return null;
  }
}

async function setAttempt(status: "success" | "failed", reason?: string): Promise<void> {
  try {
    await setDailyCache<AttemptPayload>(ATTEMPT_CACHE_KEY, {
      status,
      asOf: nowIso(),
      reason,
    });
  } catch {
    // ignore cache write failures
  }
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 9000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAddressAmounts(baseUrl: string, projectId: string, address: string): Promise<AddressAmount[]> {
  const res = await fetchWithTimeout(`${baseUrl}/addresses/${address}`, {
    headers: { project_id: projectId },
  });
  if (!res.ok) return [];
  const data = await res.json().catch(() => null) as { amount?: AddressAmount[] } | null;
  return data?.amount ?? [];
}

async function resolveFundHoldingsAddress(baseUrl: string, projectId: string, lybiUnit: string): Promise<{
  address: string | null;
  amounts: AddressAmount[];
}> {
  const res = await fetchWithTimeout(
    `${baseUrl}/assets/${lybiUnit}/addresses?count=12&order=desc`,
    { headers: { project_id: projectId } },
  );
  if (!res.ok) return { address: null, amounts: [] };
  const holders = await res.json().catch(() => []) as Array<{ address: string }>;

  let bestAddress: string | null = null;
  let bestAmounts: AddressAmount[] = [];
  let bestMatchCount = -1;
  let bestRawTotal = BigInt(0);

  for (const h of holders) {
    const amounts = await fetchAddressAmounts(baseUrl, projectId, h.address);
    let matchCount = 0;
    let rawTotal = BigInt(0);
    for (const c of COMPONENTS) {
      const hit = amounts.find((a) => a.unit === c.unit);
      if (hit && hit.quantity && hit.quantity !== "0") {
        matchCount += 1;
        try {
          rawTotal += BigInt(hit.quantity);
        } catch {
          // ignore malformed quantity
        }
      }
    }
    if (
      matchCount > bestMatchCount ||
      (matchCount === bestMatchCount && rawTotal > bestRawTotal)
    ) {
      bestMatchCount = matchCount;
      bestRawTotal = rawTotal;
      bestAddress = h.address;
      bestAmounts = amounts;
    }
  }

  return { address: bestAddress, amounts: bestAmounts };
}

function hasEnoughComponentMatches(amounts: AddressAmount[]): boolean {
  let matchCount = 0;
  for (const c of COMPONENTS) {
    const hit = amounts.find((a) => a.unit === c.unit);
    if (hit && hit.quantity && hit.quantity !== "0") matchCount += 1;
  }
  return matchCount >= 3;
}

async function selectHoldingsAddress(baseUrl: string, projectId: string, lybiUnit: string): Promise<{
  address: string | null;
  amounts: AddressAmount[];
}> {
  const explicitAddress = process.env.LYBI_HOLDINGS_ADDRESS?.trim();
  if (explicitAddress) {
    const amounts = await fetchAddressAmounts(baseUrl, projectId, explicitAddress);
    if (amounts.length > 0) {
      cachedHoldingsAddress = explicitAddress;
      return { address: explicitAddress, amounts };
    }
  }

  if (cachedHoldingsAddress) {
    const amounts = await fetchAddressAmounts(baseUrl, projectId, cachedHoldingsAddress);
    if (amounts.length > 0 && hasEnoughComponentMatches(amounts)) {
      return { address: cachedHoldingsAddress, amounts };
    }
  }

  const resolved = await resolveFundHoldingsAddress(baseUrl, projectId, lybiUnit);
  if (resolved.address && resolved.amounts.length > 0 && hasEnoughComponentMatches(resolved.amounts)) {
    cachedHoldingsAddress = resolved.address;
    return resolved;
  }

  return resolved;
}

async function fetchLiqwidMarketMap(): Promise<Map<string, MarketRow>> {
  const body = {
    query: `
      query Q($input: MarketsInput) {
        liqwid {
          data {
            markets(input: $input) {
              results {
                exchangeRate
                asset {
                  price
                }
                receiptAsset {
                  id
                  decimals
                }
              }
            }
          }
        }
      }
    `,
    variables: { input: { perPage: 300 } },
  };

  const res = await fetchWithTimeout(LIQWID_GQL_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) return new Map();

  const json = await res.json().catch(() => null) as any;
  const rows = json?.data?.liqwid?.data?.markets?.results;
  if (!Array.isArray(rows)) return new Map();

  const out = new Map<string, MarketRow>();
  for (const row of rows) {
    const receiptId = String(row?.receiptAsset?.id ?? "");
    const exchangeRate = toNum(row?.exchangeRate);
    const price = toNum(row?.asset?.price);
    const receiptDecimals = toNum(row?.receiptAsset?.decimals);
    if (!receiptId || exchangeRate <= 0 || price <= 0) continue;
    out.set(receiptId, { exchangeRate, price, receiptDecimals });
  }
  return out;
}

async function getAprBySymbolMap(): Promise<Map<string, number>> {
  const estimatedApr = await getDailyEstimatedLybiApr().catch(() => null);
  const map = new Map<string, number>();
  if (!estimatedApr?.components?.length) return map;
  for (const c of estimatedApr.components) {
    const symbol = String(c?.symbol ?? "");
    const supply = Number(c?.supplyApy ?? NaN);
    if (!symbol || !Number.isFinite(supply) || supply < 0) continue;
    map.set(symbol, supply);
  }
  return map;
}

function applyAprBySymbol(snapshot: CompositionResponse, aprBySymbol: Map<string, number>): CompositionResponse {
  if (!aprBySymbol.size) return snapshot;
  return {
    ...snapshot,
    slices: snapshot.slices.map((slice) => ({
      ...slice,
      aprAnnual: aprBySymbol.has(slice.symbol)
        ? (aprBySymbol.get(slice.symbol) ?? null)
        : slice.aprAnnual ?? null,
    })),
  };
}

export async function GET() {
  const projectId = process.env.BLOCKFROST_PROJECT_ID ?? "";
  const baseUrl = process.env.BLOCKFROST_BASE_URL ?? "https://cardano-mainnet.blockfrost.io/api/v0";
  const lybiUnit = process.env.LYBI_ASSET_UNIT ?? LYBI_UNIT_DEFAULT;
  const latestTrusted = await getLatestTrustedPayload();

  if (latestTrusted) {
    cachedTrustedSlices = latestTrusted.slices;
    cachedTrustedAt = latestTrusted.asOf;
    cachedHoldingsAddress = latestTrusted.holdingsAddress ?? null;
  }

    try {
      const cachedToday = await getDailyCache<TrustedPayload>(TRUSTED_CACHE_KEY);
      if (isTrustedPayload(cachedToday)) {
        cachedTrustedSlices = cachedToday.slices;
        cachedTrustedAt = cachedToday.asOf;
        cachedHoldingsAddress = cachedToday.holdingsAddress ?? null;
        const aprBySymbol = await getAprBySymbolMap();
        return respond(applyAprBySymbol(trustedResponse(cachedToday), aprBySymbol));
      }
    } catch {
      // ignore cache read failures
    }

    let attemptedToday: AttemptPayload | null = null;
    try {
      attemptedToday = await getDailyCache<AttemptPayload>(ATTEMPT_CACHE_KEY);
    } catch {
      // ignore cache read failures
    }

    // Only one live attempt per UTC day. After any attempt (success or failed),
    // always serve the latest trusted value from DB if available.
    if (attemptedToday) {
      if (latestTrusted) {
        const reason =
          attemptedToday.status === "success"
            ? "daily_fetch_already_done_using_db"
            : attemptedToday.reason ?? "daily_fetch_failed_using_db";
        const aprBySymbol = await getAprBySymbolMap();
        return respond(applyAprBySymbol(latestFallbackResponse(latestTrusted, reason), aprBySymbol));
      }
      const reason =
        attemptedToday.status === "success"
          ? "daily_fetch_done_no_trusted_db"
          : attemptedToday.reason ?? "daily_fetch_failed_no_trusted_db";
      return respond(staticFallbackResponse(reason, null));
    }

    if (!projectId || !baseUrl) {
      await setAttempt("failed", "missing_blockfrost_env");
      if (latestTrusted) {
        const aprBySymbol = await getAprBySymbolMap();
        return respond(applyAprBySymbol(latestFallbackResponse(latestTrusted, "missing_blockfrost_env_using_db"), aprBySymbol));
      }
      return respond(staticFallbackResponse("missing_blockfrost_env", null));
    }

    try {
      const [holdings, marketMap] = await Promise.all([
        selectHoldingsAddress(baseUrl, projectId, lybiUnit),
        fetchLiqwidMarketMap(),
      ]);
      let aprBySymbol = await getAprBySymbolMap();

      if (!holdings.address || holdings.amounts.length === 0) {
        await setAttempt("failed", "holdings_not_found");
        if (latestTrusted) {
          return respond(applyAprBySymbol(latestFallbackResponse(latestTrusted, "holdings_not_found_using_db"), aprBySymbol));
        }
        return respond(staticFallbackResponse("holdings_not_found_no_latest", null));
      }

      const valueRows: Array<{ symbol: string; label: string; usd: number; rawQty: number }> = [];
      for (const c of COMPONENTS) {
        const hit = holdings.amounts.find((a) => a.unit === c.unit);
        if (!hit) continue;
        const raw = toNum(hit.quantity);
        if (raw <= 0) continue;

        const m = marketMap.get(c.unit);
        if (!m) continue;

        const qty = raw / Math.pow(10, m.receiptDecimals || 6);
        const usd = qty * m.exchangeRate * m.price;
        if (usd > 0) valueRows.push({ symbol: c.symbol, label: c.label, usd, rawQty: qty });
      }

      if (valueRows.length <= 0) {
        await setAttempt("failed", "value_rows_empty");
        if (latestTrusted) {
          return respond(applyAprBySymbol(latestFallbackResponse(latestTrusted, "value_rows_empty_using_db"), aprBySymbol));
        }
        return respond(staticFallbackResponse("value_rows_empty_no_latest", null));
      }

      const totalUsd = valueRows.reduce((acc, x) => acc + x.usd, 0);
      if (!(totalUsd > 0)) {
        await setAttempt("failed", "total_usd_non_positive");
        if (latestTrusted) {
          return respond(applyAprBySymbol(latestFallbackResponse(latestTrusted, "total_usd_non_positive_using_db"), aprBySymbol));
        }
        return respond(staticFallbackResponse("total_usd_non_positive_no_latest", null));
      }

      const slices = valueRows.map((x) => ({
        symbol: x.symbol,
        label: x.label,
        percent: (x.usd / totalUsd) * 100,
        aprAnnual: aprBySymbol.has(x.symbol) ? (aprBySymbol.get(x.symbol) ?? null) : null,
      }));
      const payload: TrustedPayload = {
        asOf: nowIso(),
        source: TRUSTED_SOURCE,
        holdingsAddress: holdings.address,
        slices,
      };
      cachedTrustedSlices = payload.slices;
      cachedTrustedAt = payload.asOf;
      cachedHoldingsAddress = payload.holdingsAddress;
      try {
        await setDailyCache(TRUSTED_CACHE_KEY, payload);
      } catch {
        // ignore cache write failures
      }
      if (!aprBySymbol.size) {
        aprBySymbol = await getAprBySymbolMap();
      }
      await setAttempt("success", "updated_from_blockfrost");
      return respond(applyAprBySymbol(trustedResponse(payload), aprBySymbol));
  } catch (err) {
    await setAttempt(
      "failed",
      `live_fetch_error:${err instanceof Error ? err.message.slice(0, 120) : "unknown"}`,
    );
    if (latestTrusted) {
      const aprBySymbol = await getAprBySymbolMap();
      return respond(applyAprBySymbol(latestFallbackResponse(latestTrusted, "live_fetch_error_using_db"), aprBySymbol));
    }
    return respond(staticFallbackResponse("live_fetch_error_no_latest", null));
  }
}
