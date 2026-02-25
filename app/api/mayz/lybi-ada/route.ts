import { NextResponse } from "next/server";
import { fetchMayzNavSnapshot, MAYZ_LYBI_ADA_PRICE_URL } from "@/lib/mayz";

export const dynamic = "force-dynamic";

export async function GET() {
  const snapshot = await fetchMayzNavSnapshot().catch(() => null);
  if (!snapshot) {
    return NextResponse.json(
      {
        ok: false,
        error: "mayz_live_unavailable",
        endpoint: MAYZ_LYBI_ADA_PRICE_URL,
      },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      source: snapshot.source,
      navAda: snapshot.navAda,
      asOf: snapshot.asOf,
      fetchedAt: snapshot.fetchedAt,
      endpoint: MAYZ_LYBI_ADA_PRICE_URL,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
