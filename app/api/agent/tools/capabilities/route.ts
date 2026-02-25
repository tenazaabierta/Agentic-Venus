import { NextRequest } from "next/server";
import { listCapabilities, noStoreJson, requireAgentAuth } from "@/lib/agentTools";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = requireAgentAuth(req);
  if (!auth.ok) return auth.res;

  return noStoreJson({
    ok: true,
    requestId: auth.auth.requestId,
    agentId: auth.auth.agentId,
    capabilities: listCapabilities(),
  });
}
