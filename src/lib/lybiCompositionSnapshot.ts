import { getDailyCache, getLatestCache } from "./dailyCache";
import { getDailyEstimatedLybiApr } from "./lybiApr";

type Slice = { symbol: string; label: string; percent: number; aprAnnual: number | null };

const TRUSTED_SOURCE = "Liqwid v2 (exchangeRate * oracle price) + Blockfrost holdings";
const TRUSTED_CACHE_KEY = "blockfrost:lybi-composition:trusted";
const ATTEMPT_CACHE_KEY = "blockfrost:lybi-composition:attempt";

const DEFAULT_COMPOSITION: Slice[] = [
  { symbol: "qDJED", label: "qDJED", percent: 25, aprAnnual: null },
  { symbol: "qiUSD", label: "qiUSD", percent: 25, aprAnnual: null },
  { symbol: "qUSDM", label: "qUSDM", percent: 25, aprAnnual: null },
  { symbol: "qUSDA", label: "qUSDA", percent: 25, aprAnnual: null },
];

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

export type CompositionSnapshot = {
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

function isTrustedPayload(value: TrustedPayload | null | undefined): value is TrustedPayload {
  return Boolean(
    value &&
    value.source === TRUSTED_SOURCE &&
    normalizeSlices(value.slices).length > 0,
  );
}

function trustedResponse(payload: TrustedPayload): CompositionSnapshot {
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

function latestFallbackResponse(payload: TrustedPayload, reasonCode: string): CompositionSnapshot {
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

function staticFallbackResponse(reasonCode: string): CompositionSnapshot {
  return {
    asOf: nowIso(),
    source: "Static fallback",
    holdingsAddress: null,
    slices: DEFAULT_COMPOSITION,
    status: "fallback_static",
    reasonCode,
    lastTrustedAsOf: null,
  };
}

async function enrichWithApr(snapshot: CompositionSnapshot): Promise<CompositionSnapshot> {
  if (!Array.isArray(snapshot.slices) || snapshot.slices.length === 0) return snapshot;
  const estimatedApr = await getDailyEstimatedLybiApr().catch(() => null);
  if (!estimatedApr?.components?.length) return snapshot;

  const aprBySymbol = new Map<string, number>();
  for (const c of estimatedApr.components) {
    const symbol = String(c?.symbol ?? "");
    const supply = Number(c?.supplyApy ?? NaN);
    if (!symbol || !Number.isFinite(supply) || supply < 0) continue;
    aprBySymbol.set(symbol, supply);
  }
  if (!aprBySymbol.size) return snapshot;

  return {
    ...snapshot,
    slices: snapshot.slices.map((slice) => ({
      ...slice,
      aprAnnual: aprBySymbol.has(slice.symbol)
        ? aprBySymbol.get(slice.symbol) ?? null
        : slice.aprAnnual ?? null,
    })),
  };
}

export async function getCompositionSnapshotFromDbFirst(): Promise<CompositionSnapshot> {
  const cachedToday = await getDailyCache<TrustedPayload>(TRUSTED_CACHE_KEY).catch(() => null);
  if (isTrustedPayload(cachedToday)) return enrichWithApr(trustedResponse(cachedToday));

  const latest = await getLatestCache<TrustedPayload>(TRUSTED_CACHE_KEY).catch(() => null);
  const latestTrusted = isTrustedPayload(latest?.payload) ? latest.payload : null;

  const attemptedToday = await getDailyCache<AttemptPayload>(ATTEMPT_CACHE_KEY).catch(() => null);
  if (attemptedToday && latestTrusted) {
    const reason = attemptedToday.status === "success"
      ? "daily_fetch_already_done_using_db"
      : attemptedToday.reason ?? "daily_fetch_failed_using_db";
    return enrichWithApr(latestFallbackResponse(latestTrusted, reason));
  }
  if (latestTrusted) {
    return enrichWithApr(latestFallbackResponse(latestTrusted, "using_latest_trusted_db"));
  }
  if (attemptedToday) {
    const reason = attemptedToday.status === "success"
      ? "daily_fetch_done_no_trusted_db"
      : attemptedToday.reason ?? "daily_fetch_failed_no_trusted_db";
    return enrichWithApr(staticFallbackResponse(reason));
  }
  return enrichWithApr(staticFallbackResponse("no_trusted_snapshot"));
}
