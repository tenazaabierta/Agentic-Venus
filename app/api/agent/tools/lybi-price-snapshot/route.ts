import { NextRequest } from "next/server";
import { getDashboardPriceSnapshot } from "@/lib/lybiPriceSnapshot";
import { noStoreJson, requireAgentAuth } from "@/lib/agentTools";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = requireAgentAuth(req, ["market.lybi.snapshot.read"]);
  if (!auth.ok) return auth.res;

  const snapshot = await getDashboardPriceSnapshot().catch(() => null);
  if (!snapshot) {
    return noStoreJson(
      {
        ok: false,
        requestId: auth.auth.requestId,
        error: "snapshot_unavailable",
      },
      { status: 503 },
    );
  }

  return noStoreJson({
    ok: true,
    requestId: auth.auth.requestId,
    agentId: auth.auth.agentId,
    snapshot,
  });
}
