import * as https from "node:https";

/**
 * LYBI/ADA source policy:
 *   - Only source: MAYZ price API (priceADAx1e6).
 *
 * ADA/USD sources (tried in order):
 *   1. Binance public ticker
 *   2. Kraken public ticker
 *   3. CoinGecko
 *   4. Coinpaprika
 *   5. Bitfinex
 */

export const MAYZ_DAPP_PAGE = "https://dapp.mayz.io/";
const LYBI_POLICY_DEFAULT = "99bd60b03112617ef3b4a6f8339ccbf882e9c043bd3277df64e0e3dc";
const LYBI_TOKEN_NAME_HEX_DEFAULT = "4c6971776964205969656c642d42656172696e6720496e646578";
export const MAYZ_LYBI_ADA_PRICE_URL = `https://dapp.mayz.io/api/prices/get-priceADAx1e6?CS=${encodeURIComponent(LYBI_POLICY_DEFAULT)}&TN_Hex=${encodeURIComponent(LYBI_TOKEN_NAME_HEX_DEFAULT)}`;

const HEADERS: Record<string, string> = {
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: MAYZ_DAPP_PAGE,
  Origin: "https://dapp.mayz.io",
};

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

const MAYZ_REQUEST_HEADER_PROFILES: Array<Record<string, string>> = [
  {
    Accept: "application/json, text/plain, */*",
  },
  {
    Accept: "application/json, text/plain, */*",
    "User-Agent": BROWSER_UA,
  },
  {
    ...HEADERS,
    "User-Agent": BROWSER_UA,
  },
];

function buildMayzPriceApiUrl(): string {
  // Fixed canonical endpoint for LYBI ADA price.
  return MAYZ_LYBI_ADA_PRICE_URL;
}

async function fetchTextWithHttps(url: string, headers: Record<string, string>, timeoutMs: number): Promise<{ ok: boolean; status: number; body: string }> {
  return await new Promise((resolve) => {
    const u = new URL(url);
    const req = https.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port ? Number(u.port) : undefined,
        method: "GET",
        path: `${u.pathname}${u.search}`,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          const status = Number(res.statusCode ?? 0);
          resolve({ ok: status >= 200 && status < 300, status, body });
        });
      },
    );
    req.on("error", () => resolve({ ok: false, status: 0, body: "" }));
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error("timeout"));
    });
    req.end();
  });
}

function extractPriceFromMayzPriceApi(data: unknown): number | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const raw = Number(
    d.priceADAx1e6 ??
    d.price_ada_x1e6 ??
    d.priceAdaX1e6 ??
    d.price ??
    d.value,
  );
  if (!Number.isFinite(raw) || raw <= 0) return null;
  // Endpoint is documented as ADA * 1e6
  const ada = raw >= 1_000_000 ? raw / 1_000_000 : raw;
  if (!Number.isFinite(ada) || ada <= 0) return null;
  if (ada < 1 || ada > 10_000) return null;
  return ada;
}

function extractIsoFromEpochMs(raw: unknown): string | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  try {
    return new Date(n).toISOString();
  } catch {
    return null;
  }
}

function extractPriceFromMayzRawText(rawText: string): { priceAda: number | null; asOf: string | null } {
  const priceMatch = rawText.match(/"priceADAx1e6"\s*:\s*"?(?<v>\d+)"?/);
  const dateMatch = rawText.match(/"date"\s*:\s*"?(?<v>\d+)"?/);
  const raw = priceMatch?.groups?.v ? Number(priceMatch.groups.v) : NaN;
  const priceAda = Number.isFinite(raw) && raw > 0 ? raw / 1_000_000 : null;
  const asOf = extractIsoFromEpochMs(dateMatch?.groups?.v ?? null);
  return { priceAda, asOf };
}

export async function fetchWithTimeout(url: string, headers: Record<string, string>, timeoutMs = 8000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { headers, cache: "no-store", signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export type MayzNavSnapshot = {
  navAda: number;
  source: "mayz_price_api";
  asOf: string | null;
  fetchedAt: string;
};

async function fetchMayzNavSnapshotOnce(timeoutMs: number): Promise<MayzNavSnapshot | null> {
  const url = buildMayzPriceApiUrl();
  for (const headers of MAYZ_REQUEST_HEADER_PROFILES) {
    const fetchedAt = new Date().toISOString();
    let rawText = "";
    let ok = false;
    const res = await fetchWithTimeout(url, headers, timeoutMs).catch(() => null);
    if (res) {
      ok = !!res.ok;
      rawText = await res.text().catch(() => "");
    }
    if (!ok) {
      // Some serverless environments get blocked/timed out by the upstream when using undici fetch.
      // Retry with node:https (HTTP/1.1) against the exact same MAYZ endpoint before giving up.
      const alt = await fetchTextWithHttps(url, headers, timeoutMs).catch(() => null);
      if (alt?.ok) {
        ok = true;
        rawText = alt.body;
      }
    }
    if (!ok || !rawText) continue;

    let json: any = null;
    try {
      json = JSON.parse(rawText);
    } catch {
      // raw-text parse fallback below
    }

    const fromJson = extractPriceFromMayzPriceApi(json);
    if (fromJson !== null) {
      return {
        navAda: fromJson,
        source: "mayz_price_api",
        asOf: extractIsoFromEpochMs(json?.date),
        fetchedAt,
      };
    }

    const fromText = extractPriceFromMayzRawText(rawText);
    if (fromText.priceAda !== null && fromText.priceAda > 0) {
      return {
        navAda: fromText.priceAda,
        source: "mayz_price_api",
        asOf: fromText.asOf,
        fetchedAt,
      };
    }
  }

  return null;
}

export async function fetchMayzNavSnapshot(opts?: {
  maxAttempts?: number;
  baseTimeoutMs?: number;
  timeoutStepMs?: number;
  retryBackoffMs?: number;
}): Promise<MayzNavSnapshot | null> {
  const maxAttempts = Math.max(1, Number(opts?.maxAttempts ?? 4));
  const baseTimeoutMs = Math.max(500, Number(opts?.baseTimeoutMs ?? 9000));
  const timeoutStepMs = Math.max(0, Number(opts?.timeoutStepMs ?? 2000));
  const retryBackoffMs = Math.max(0, Number(opts?.retryBackoffMs ?? 200));

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const timeoutMs = baseTimeoutMs + attempt * timeoutStepMs;
    const snapshot = await fetchMayzNavSnapshotOnce(timeoutMs).catch(() => null);
    if (snapshot && snapshot.navAda > 0) return snapshot;
    if (attempt < maxAttempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, retryBackoffMs * (attempt + 1)));
    }
  }
  return null;
}

/**
 * Fetch LYBI price in ADA from the MAYZ dapp.
 * Returns null if all sources fail.
 */
export async function fetchMayzNav(): Promise<number | null> {
  const snapshot = await fetchMayzNavSnapshot().catch(() => null);
  return snapshot?.navAda ?? null;
}

export type LybiAdaPrimarySnapshot = {
  navAda: number;
  asOf: string | null;
  fetchedAt: string;
  source: "mayz";
};

export async function getLybiAdaPrimarySnapshot(opts?: {
  forceRefresh?: boolean;
  maxAttempts?: number;
  baseTimeoutMs?: number;
  timeoutStepMs?: number;
  retryBackoffMs?: number;
}): Promise<LybiAdaPrimarySnapshot | null> {
  const live = await fetchMayzNavSnapshot({
    maxAttempts: opts?.maxAttempts,
    baseTimeoutMs: opts?.baseTimeoutMs,
    timeoutStepMs: opts?.timeoutStepMs,
    retryBackoffMs: opts?.retryBackoffMs,
  }).catch(() => null);
  if (!live || live.navAda <= 0) return null;
  return {
    navAda: live.navAda,
    asOf: live.asOf ?? null,
    fetchedAt: live.fetchedAt,
    source: "mayz",
  };
}

/**
 * Fetch ADA/USD price from multiple public APIs (no API key needed).
 */
export async function fetchAdaUsdPrice(): Promise<number | null> {
  const coinGeckoApiKey = process.env.COINGECKO_API_KEY?.trim();
  if (coinGeckoApiKey) {
    try {
      const res = await fetchWithTimeout(
        "https://pro-api.coingecko.com/api/v3/simple/price?ids=cardano&vs_currencies=usd",
        {
          Accept: "application/json",
          "x-cg-pro-api-key": coinGeckoApiKey,
        },
        5000,
      );
      if (res.ok) {
        const data = await res.json().catch(() => null) as any;
        const price = Number(data?.cardano?.usd);
        if (Number.isFinite(price) && price > 0) return price;
      }
    } catch {
      // continue with other sources
    }
  }

  const sources: Array<{ url: string; extract: (data: any) => number | undefined }> = [
    {
      url: "https://api.binance.com/api/v3/ticker/price?symbol=ADAUSDT",
      extract: (d) => Number(d?.price),
    },
    {
      url: "https://api.kraken.com/0/public/Ticker?pair=ADAUSD",
      extract: (d) => {
        const key = Object.keys(d?.result ?? {})[0];
        return key ? Number(d.result[key]?.c?.[0]) : undefined;
      },
    },
    {
      url: "https://api.coingecko.com/api/v3/simple/price?ids=cardano&vs_currencies=usd",
      extract: (d) => d?.cardano?.usd,
    },
    {
      url: "https://api.coinpaprika.com/v1/tickers/ada-cardano",
      extract: (d) => d?.quotes?.USD?.price,
    },
    {
      url: "https://api.bitfinex.com/v2/ticker/tADAUSD",
      extract: (d) => (Array.isArray(d) ? Number(d[6]) : undefined),
    },
  ];

  for (const { url, extract } of sources) {
    try {
      const res = await fetchWithTimeout(url, { Accept: "application/json" }, 5000);
      if (!res.ok) continue;
      const data = await res.json().catch(() => null);
      if (!data) continue;
      const price = extract(data);
      if (typeof price === "number" && Number.isFinite(price) && price > 0) return price;
    } catch {
      continue;
    }
  }

  return null;
}
