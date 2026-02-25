import { getDailyCache, getLatestCache, setDailyCache } from "./dailyCache";

const LYBI_FEE_CACHE_KEY = "lybi:fund-fee:annual";
const LYBI_FEE_DEFAULT_BPX1E3 = 100000;
const LYBI_FEE_DENOMINATOR = 10_000_000;
export const LYBI_MANAGER_SHARE_IN_BPX1E2 = 3300;
export const LYBI_REFERRAL_SHARE = LYBI_MANAGER_SHARE_IN_BPX1E2 / 10_000;

export type LybiFeeSnapshot = {
  annualRate: number;
  rawBpX1e3: number;
  source: string;
  asOf: string;
};

function nowIso(): string {
  return new Date().toISOString();
}

function toNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function normalizeAnnualRate(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  if (rate > 1 && rate <= 100) return rate / 100;
  if (rate > 100) return rate / LYBI_FEE_DENOMINATOR;
  return rate;
}

function buildFallbackSnapshot(source: string): LybiFeeSnapshot {
  const fromAnnualEnv = normalizeAnnualRate(toNum(process.env.LYBI_FUND_FEE_ANNUAL));
  if (fromAnnualEnv > 0) {
    return {
      annualRate: fromAnnualEnv,
      rawBpX1e3: Math.round(fromAnnualEnv * LYBI_FEE_DENOMINATOR),
      source,
      asOf: nowIso(),
    };
  }

  const fromBpx1e3EnvRaw = toNum(process.env.LYBI_FUND_FEE_BPX1E3);
  if (Number.isFinite(fromBpx1e3EnvRaw) && fromBpx1e3EnvRaw > 0) {
    const annualRate = normalizeAnnualRate(fromBpx1e3EnvRaw);
    if (annualRate > 0) {
      return {
        annualRate,
        rawBpX1e3: Math.round(fromBpx1e3EnvRaw),
        source,
        asOf: nowIso(),
      };
    }
  }

  return {
    annualRate: LYBI_FEE_DEFAULT_BPX1E3 / LYBI_FEE_DENOMINATOR,
    rawBpX1e3: LYBI_FEE_DEFAULT_BPX1E3,
    source,
    asOf: nowIso(),
  };
}

function isValidSnapshot(v: unknown): v is LybiFeeSnapshot {
  if (!v || typeof v !== "object") return false;
  const obj = v as LybiFeeSnapshot;
  return (
    typeof obj.source === "string"
    && typeof obj.asOf === "string"
    && Number.isFinite(obj.annualRate)
    && obj.annualRate > 0
    && obj.annualRate < 1
    && Number.isFinite(obj.rawBpX1e3)
    && obj.rawBpX1e3 > 0
  );
}

export async function getDailyLybiFeeSnapshot(): Promise<LybiFeeSnapshot> {
  const today = await getDailyCache<LybiFeeSnapshot>(LYBI_FEE_CACHE_KEY).catch(() => null);
  if (today && isValidSnapshot(today)) return today;

  const latest = await getLatestCache<LybiFeeSnapshot>(LYBI_FEE_CACHE_KEY).catch(() => null);
  if (latest?.payload && isValidSnapshot(latest.payload)) return latest.payload;

  const fallback = buildFallbackSnapshot("lybi_datum_default");
  await setDailyCache<LybiFeeSnapshot>(LYBI_FEE_CACHE_KEY, fallback).catch(() => undefined);
  return fallback;
}

export function calcReferralBonusUsd(depositUsd: number, feeAnnualRate: number): number {
  const amount = Number(depositUsd);
  const fee = Number(feeAnnualRate);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (!Number.isFinite(fee) || fee <= 0) return 0;
  return amount * fee * LYBI_REFERRAL_SHARE;
}
