import { NextRequest, NextResponse } from "next/server";

type AgentAuth = {
  agentId: string;
  requestId: string;
  scopes: string[];
};

function parseBearer(req: NextRequest): string | null {
  const auth = req.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return null;
  const token = auth.slice("Bearer ".length).trim();
  return token || null;
}

function splitScopes(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function requireAgentAuth(req: NextRequest, requiredScopes: string[] = []) {
  const apiKey = process.env.AGENT_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false as const,
      res: NextResponse.json({ error: "agent_api_disabled" }, { status: 503 }),
    };
  }

  const token = parseBearer(req);
  if (!token || token !== apiKey) {
    return {
      ok: false as const,
      res: NextResponse.json({ error: "unauthorized" }, { status: 401 }),
    };
  }

  const agentId = (req.headers.get("x-agent-id") ?? "agent-unknown").trim().slice(0, 120) || "agent-unknown";
  const requestId =
    (req.headers.get("x-request-id") ?? req.headers.get("x-correlation-id") ?? crypto.randomUUID())
      .trim()
      .slice(0, 120) || crypto.randomUUID();
  const scopes = splitScopes(req.headers.get("x-agent-scopes"));

  const missing = requiredScopes.filter((scope) => !scopes.includes(scope));
  if (requiredScopes.length > 0 && missing.length > 0) {
    return {
      ok: false as const,
      res: NextResponse.json({ error: "forbidden", missingScopes: missing }, { status: 403 }),
    };
  }

  const auth: AgentAuth = { agentId, requestId, scopes };
  return { ok: true as const, auth };
}

export function noStoreJson(data: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers ?? {});
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
  return NextResponse.json(data, { ...(init ?? {}), headers });
}

export function listCapabilities() {
  return [
    {
      name: "system.health.read",
      version: "1.0.0",
      method: "GET",
      path: "/api/agent/tools/health",
      risk: "low",
      requiredScopes: ["system.health.read"],
      idempotent: true,
    },
    {
      name: "market.lybi.snapshot.read",
      version: "1.0.0",
      method: "GET",
      path: "/api/agent/tools/lybi-price-snapshot",
      risk: "low",
      requiredScopes: ["market.lybi.snapshot.read"],
      idempotent: true,
    },
  ] as const;
}
