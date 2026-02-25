import { NextRequest } from "next/server";
import { noStoreJson, requireAgentAuth } from "@/lib/agentTools";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = requireAgentAuth(req, ["system.health.read"]);
  if (!auth.ok) return auth.res;

  return noStoreJson({
    ok: true,
    service: "cashbridge-api",
    requestId: auth.auth.requestId,
    agentId: auth.auth.agentId,
    asOf: new Date().toISOString(),
  });
}
