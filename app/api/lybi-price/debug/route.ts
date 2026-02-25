import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/routeAuth";
import {
  MAYZ_LYBI_ADA_PRICE_URL,
  fetchAdaUsdPrice,
  fetchMayzNavSnapshot,
  fetchWithTimeout,
} from "@/lib/mayz";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.res;

  const [snapshot, adaUsd, rawResponse] = await Promise.all([
    fetchMayzNavSnapshot().catch(() => null),
    fetchAdaUsdPrice().catch(() => null),
    fetchWithTimeout(MAYZ_LYBI_ADA_PRICE_URL, { Accept: "application/json" }, 9000)
      .then(async (res) => {
        const text = await res.text().catch(() => null);
        return {
          ok: res.ok,
          status: res.status,
          body: text,
        };
      })
      .catch(() => null),
  ]);

  return NextResponse.json({
    timestamp: new Date().toISOString(),
    sourcePolicy: "LYBI_ADA_PRICE_SOURCE=MAYZ_PRICE_API_ONLY",
    mayzEndpoint: MAYZ_LYBI_ADA_PRICE_URL,
    mayzRaw: rawResponse ?? { ok: false, status: 0, body: null },
    mayzParsed: snapshot
      ? {
          navAda: snapshot.navAda,
          asOf: snapshot.asOf,
          fetchedAt: snapshot.fetchedAt,
        }
      : null,
    adaUsd: adaUsd ?? null,
    lybiUsdComputed: snapshot && adaUsd ? snapshot.navAda * adaUsd : null,
  });
}
