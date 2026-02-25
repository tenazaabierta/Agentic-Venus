import { NextRequest } from "next/server";

const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

function contentLengthExceeds(req: NextRequest, maxBytes: number): boolean {
  const header = req.headers.get("content-length");
  if (!header) return false;
  const parsed = Number(header);
  return Number.isFinite(parsed) && parsed > maxBytes;
}

function toPlainObjectFromParams(params: URLSearchParams): Record<string, string> {
  const obj: Record<string, string> = {};
  for (const [k, v] of params.entries()) {
    obj[String(k)] = String(v);
  }
  return obj;
}

// Record<string, unknown> is the most honest type we can give without Zod:
// callers must treat every field as unknown and narrow before use.
export async function readBody(
  req: NextRequest,
  opts?: { maxBytes?: number },
): Promise<Record<string, unknown>> {
  const maxBytes = Math.max(1024, Math.floor(Number(opts?.maxBytes) || DEFAULT_MAX_BODY_BYTES));
  if (contentLengthExceeds(req, maxBytes)) return {};

  const contentType = req.headers.get("content-type") || "";
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const raw = await req.text().catch(() => "");
    if (raw.length > maxBytes) return {};
    return toPlainObjectFromParams(new URLSearchParams(raw));
  }
  if (contentType.includes("application/json")) {
    const raw = await req.text().catch(() => "");
    if (!raw) return {};
    if (raw.length > maxBytes) return {};
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const obj: Record<string, unknown> = {};
    for (const [k, v] of form.entries()) obj[k] = String(v);
    return obj;
  }
  // fallback
  const raw = await req.text().catch(() => "");
  if (!raw || raw.length > maxBytes) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function json(data: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(data), {
    status: init?.status ?? 200,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
}
