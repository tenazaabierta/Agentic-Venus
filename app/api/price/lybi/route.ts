import { NextResponse } from "next/server";
import { fetchAdaUsdPrice, getLybiAdaPrimarySnapshot } from "@/lib/mayz";
import { setDailyCache } from "@/lib/dailyCache";
import { getLatestCoherentLybiPricePair } from "@/lib/lybiHourlyRefresh";

async function tryLivePrice(): Promise<number | null> {
  const [adaUsd, lybiAda] = await Promise.all([
    fetchAdaUsdPrice().catch(() => null),
    getLybiAdaPrimarySnapshot().catch(() => null),
  ]);
  if (!adaUsd || adaUsd <= 0 || !lybiAda || lybiAda.navAda <= 0) return null;
  await setDailyCache<number>("ada-usd:dashboard", adaUsd).catch(() => undefined);
  return lybiAda.navAda * adaUsd;
}

export const dynamic = "force-dynamic";

export async function GET() {
  const live = await tryLivePrice();
  if (live) {
    return NextResponse.json({ usdPerLybi: live, source: "MAYZ_ADA_X_ADAUSD", asOf: new Date().toISOString() });
  }
  const coherentFallback = await getLatestCoherentLybiPricePair().catch(() => null);
  if (coherentFallback && coherentFallback.navUsd > 0) {
    return NextResponse.json({
      usdPerLybi: coherentFallback.navUsd,
      source: "DB_FALLBACK_COHERENT_PAIR",
      asOf: coherentFallback.refreshedAt ?? new Date().toISOString(),
    });
  }
  return NextResponse.json(
    { error: "MAYZ_LYBI_PRICE_UNAVAILABLE" },
    { status: 503 },
  );
}
