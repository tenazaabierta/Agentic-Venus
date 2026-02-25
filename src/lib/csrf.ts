import { NextRequest } from "next/server";
import { json } from "./http";

const SAFE_FETCH_SITES = new Set(["same-origin", "same-site", "none"]);

function sameOrigin(req: NextRequest, headerValue: string): boolean {
  try {
    const requestOrigin = new URL(headerValue).origin;
    return requestOrigin === req.nextUrl.origin;
  } catch {
    return false;
  }
}

export function requireSameOrigin(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (origin && !sameOrigin(req, origin)) {
    return { ok: false as const, res: json({ error: "CSRF_BLOCKED_ORIGIN" }, { status: 403 }) };
  }

  const referer = req.headers.get("referer");
  if (referer && !sameOrigin(req, referer)) {
    return { ok: false as const, res: json({ error: "CSRF_BLOCKED_REFERER" }, { status: 403 }) };
  }

  const secFetchSite = (req.headers.get("sec-fetch-site") || "").toLowerCase().trim();
  if (secFetchSite && !SAFE_FETCH_SITES.has(secFetchSite)) {
    return { ok: false as const, res: json({ error: "CSRF_BLOCKED_FETCH_SITE" }, { status: 403 }) };
  }

  return { ok: true as const };
}
