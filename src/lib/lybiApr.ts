import { getDailyCache, getLatestCache, setDailyCache } from "./dailyCache";
import { getDailyLybiFeeSnapshot } from "./lybiFee";

const LIQWID_GQL_URL = "https://v2.api.liqwid.finance/graphql";
const LIQWID_APP_SOURCE = "cashbridge";
const TRUSTED_COMPOSITION_CACHE_KEY = "blockfrost:lybi-composition:trusted";
const LYBI_APR_CACHE_KEY = "lybi:estimated-apr:liqwid";
const LYBI_APR_ATTEMPT_CACHE_KEY = "lybi:estimated-apr:liqwid:attempt";
const FETCH_TIMEOUT_MS = 9000;
const SUPPLY_RATE_FIELDS = ["supplyAPY", "supplyAPR", "supplyApy", "supplyApr", "supplyRate"] as const;
type SupplyRateField = (typeof SUPPLY_RATE_FIELDS)[number];

const COMPONENTS: Array<{ unit: string; symbol: string; label: string }> = [
  { unit: "6df63e2fdde8b2c3b3396265b0cc824aa4fb999396b1c154280f6b0c", symbol: "qDJED", label: "qDJED" },
  { unit: "d15c36d6dec655677acb3318294f116ce01d8d9def3cc54cdd78909b", symbol: "qiUSD", label: "qiUSD" },
  { unit: "9e00df0615de0a7b121a7f961d43e23165b8e81b64786c6eb708d370", symbol: "qUSDM", label: "qUSDM" },
  { unit: "aa280c98c5b07fdfc8d7a93fb5ba84510b421388e4a18e16efa8eb5f", symbol: "qUSDA", label: "qUSDA" },
];

type TrustedCompositionPayload = {
  asOf: string;
  source: string;
  holdingsAddress: string | null;
  slices: Array<{ symbol: string; label: string; percent: number }>;
};

type AttemptPayload = {
  status: "success" | "failed";
  asOf: string;
  reason?: string;
};

export type LybiEstimatedAprPayload = {
  asOf: string;
  source: string;
  methodology: string;
  aprAnnual: number;
  aprAnnualGross: number;
  lybiFeeAnnual: number;
  lybiFeeSource: string;
  dailyRate: number;
  compositionAsOf: string;
  compositionSource: string;
  components: Array<{
    symbol: string;
    label: string;
    weightPercent: number;
    supplyApy: number;
    weightedApy: number;
  }>;
};

function nowIso(): string {
  return new Date().toISOString();
}

function toNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function normalizeAnnualRate(raw: number): number {
  if (!Number.isFinite(raw) || raw < 0) return 0;
  let rate = raw;
  if (rate > 1000) {
    rate = rate / 10000;
  } else if (rate > 100) {
    rate = rate / 100;
  } else if (rate > 1.5) {
    rate = rate / 100;
  }
  return Math.max(0, rate);
}

function normalizeReason(reason: string): string {
  return reason.length <= 160 ? reason : reason.slice(0, 160);
}

function annualToDailyCompounded(annualRate: number): number {
  if (!Number.isFinite(annualRate) || annualRate <= 0) return 0;
  return Math.pow(1 + annualRate, 1 / 365) - 1;
}

async function setAttempt(status: "success" | "failed", reason?: string): Promise<void> {
  try {
    await setDailyCache<AttemptPayload>(LYBI_APR_ATTEMPT_CACHE_KEY, {
      status,
      asOf: nowIso(),
      reason,
    });
  } catch {
    // ignore cache write failures
  }
}

async function getLatestAprFromDb(): Promise<LybiEstimatedAprPayload | null> {
  try {
    const latest = await getLatestCache<LybiEstimatedAprPayload>(LYBI_APR_CACHE_KEY);
    if (!latest?.payload) return null;
    return latest.payload;
  } catch {
    return null;
  }
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = FETCH_TIMEOUT_MS): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLiqwidSupplyRateByField(field: SupplyRateField): Promise<Map<string, number>> {
  const body = {
    query: `
      query GetMarketsForApr($input: MarketsInput) {
        liqwid {
          data {
            markets(input: $input) {
              results {
                supplyRate: ${field}
                receiptAsset {
                  id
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
    headers: {
      "content-type": "application/json",
      "x-app-source": LIQWID_APP_SOURCE,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`liqwid_http_${res.status}`);

  const json = await res.json().catch(() => null) as any;
  const rows = json?.data?.liqwid?.data?.markets?.results;
  if (!Array.isArray(rows)) throw new Error("liqwid_payload_invalid");

  const out = new Map<string, number>();
  for (const row of rows) {
    const receiptId = String(row?.receiptAsset?.id ?? "");
    const supplyRate = normalizeAnnualRate(toNum(row?.supplyRate));
    if (!receiptId || supplyRate < 0) continue;
    out.set(receiptId, supplyRate);
  }
  return out;
}

async function fetchLiqwidSupplyRateByReceiptUnit(): Promise<{ rates: Map<string, number>; field: SupplyRateField }> {
  let lastError: Error | null = null;
  for (const field of SUPPLY_RATE_FIELDS) {
    try {
      const rates = await fetchLiqwidSupplyRateByField(field);
      if (rates.size > 0) return { rates, field };
      lastError = new Error(`liqwid_${field}_empty`);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error("liqwid_supply_rate_fetch_failed");
    }
  }
  throw lastError ?? new Error("liqwid_supply_rate_fetch_failed");
}

function getWeightMapFromComposition(payload: TrustedCompositionPayload): Map<string, number> {
  const map = new Map<string, number>();
  for (const slice of payload.slices ?? []) {
    const symbol = String(slice?.symbol ?? "").trim();
    const percent = toNum(slice?.percent);
    if (!symbol || percent <= 0) continue;
    map.set(symbol, percent);
  }
  return map;
}

export async function getDailyEstimatedLybiApr(): Promise<LybiEstimatedAprPayload | null> {
  try {
    const todayCached = await getDailyCache<LybiEstimatedAprPayload>(LYBI_APR_CACHE_KEY);
    if (todayCached && Number.isFinite(todayCached.aprAnnual)) return todayCached;
  } catch {
    // ignore cache read failures
  }

  let attemptedToday: AttemptPayload | null = null;
  try {
    attemptedToday = await getDailyCache<AttemptPayload>(LYBI_APR_ATTEMPT_CACHE_KEY);
  } catch {
    // ignore cache read failures
  }
  if (attemptedToday) {
    const latest = await getLatestAprFromDb();
    // If we have a previously computed APR snapshot, use it.
    // If not, retry live fetch even after a failed daily attempt,
    // otherwise APY can remain missing the whole day.
    if (latest && Number.isFinite(latest.aprAnnual)) return latest;
  }

  const trustedCompositionLatest = await getLatestCache<TrustedCompositionPayload>(TRUSTED_COMPOSITION_CACHE_KEY).catch(() => null);
  const trustedComposition = trustedCompositionLatest?.payload ?? null;
  if (!trustedComposition || !Array.isArray(trustedComposition.slices) || trustedComposition.slices.length === 0) {
    await setAttempt("failed", "missing_trusted_composition");
    return getLatestAprFromDb();
  }

  const weightBySymbol = getWeightMapFromComposition(trustedComposition);
  const weightSum = COMPONENTS.reduce((acc, c) => acc + Math.max(0, weightBySymbol.get(c.symbol) ?? 0), 0);
  if (!(weightSum > 0)) {
    await setAttempt("failed", "invalid_composition_weights");
    return getLatestAprFromDb();
  }

  try {
    const [{ rates: supplyRateByUnit, field: supplyField }, lybiFee] = await Promise.all([
      fetchLiqwidSupplyRateByReceiptUnit(),
      getDailyLybiFeeSnapshot(),
    ]);
    const components = COMPONENTS.map((c) => {
      const rawWeight = Math.max(0, weightBySymbol.get(c.symbol) ?? 0);
      const weightPercent = (rawWeight / weightSum) * 100;
      const supplyApy = Math.max(0, supplyRateByUnit.get(c.unit) ?? 0);
      const weightedApy = (weightPercent / 100) * supplyApy;
      return {
        symbol: c.symbol,
        label: c.label,
        weightPercent,
        supplyApy,
        weightedApy,
      };
    });

    const aprAnnualGross = Math.max(0, components.reduce((acc, c) => acc + c.weightedApy, 0));
    const lybiFeeAnnual = Math.max(0, Math.min(0.95, Number(lybiFee.annualRate ?? 0)));
    const aprAnnualNet = Math.max(0, (1 + aprAnnualGross) * (1 - lybiFeeAnnual) - 1);
    const payload: LybiEstimatedAprPayload = {
      asOf: nowIso(),
      source: `Liqwid v2 ${supplyField} weighted by LYBI composition (net of LYBI fee)`,
      methodology: "weighted_supply_apy_net_lybi_fee",
      aprAnnual: aprAnnualNet,
      aprAnnualGross,
      lybiFeeAnnual,
      lybiFeeSource: lybiFee.source,
      dailyRate: annualToDailyCompounded(aprAnnualNet),
      compositionAsOf: trustedComposition.asOf,
      compositionSource: trustedComposition.source,
      components,
    };

    try {
      await setDailyCache<LybiEstimatedAprPayload>(LYBI_APR_CACHE_KEY, payload);
    } catch {
      // ignore cache write failures
    }
    await setAttempt("success", "updated_from_liqwid_supply_apy");
    return payload;
  } catch (err) {
    await setAttempt(
      "failed",
      normalizeReason(err instanceof Error ? `liqwid_fetch_error:${err.message}` : "liqwid_fetch_error"),
    );
    return getLatestAprFromDb();
  }
}
