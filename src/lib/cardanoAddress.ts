export type CardanoNetwork = "mainnet" | "testnet";

import { bech32 } from "@scure/base";

function normalizedAddress(value: string): string {
  return String(value ?? "").trim().toLowerCase();
}

const CARDANO_BECH32_MAX_LEN = 256;

function decodeShelleyAddress(value: string): { hrp: string; bytes: Uint8Array } | null {
  const normalized = normalizedAddress(value);
  if (!normalized || normalized.length > CARDANO_BECH32_MAX_LEN) return null;
  if (!normalized.includes("1")) return null;
  try {
    const decoded = bech32.decode(normalized as `${string}1${string}`, CARDANO_BECH32_MAX_LEN);
    const bytes = Uint8Array.from(bech32.fromWords(decoded.words));
    if (bytes.length < 1) return null;
    return { hrp: decoded.prefix, bytes };
  } catch {
    return null;
  }
}

function networkFromDecodedAddress(decoded: { hrp: string; bytes: Uint8Array }): CardanoNetwork | null {
  if (decoded.hrp !== "addr" && decoded.hrp !== "addr_test") return null;
  const header = decoded.bytes[0];
  const addressType = header >> 4;
  const networkId = header & 0x0f;
  // Shelley payment addresses are types 0..7.
  if (addressType < 0 || addressType > 7) return null;
  if (decoded.hrp === "addr" && networkId === 1) return "mainnet";
  if (decoded.hrp === "addr_test" && networkId === 0) return "testnet";
  return null;
}

export function parseCardanoAddressNetwork(value: string): CardanoNetwork | null {
  const decoded = decodeShelleyAddress(value);
  if (!decoded) return null;
  return networkFromDecodedAddress(decoded);
}

export function isCardanoAddress(value: string, expectedNetwork?: CardanoNetwork): boolean {
  const network = parseCardanoAddressNetwork(value);
  if (!network) return false;
  if (!expectedNetwork) return true;
  return network === expectedNetwork;
}

export function inferCardanoNetworkFromBlockfrost(baseUrl: string): CardanoNetwork | null {
  const lower = String(baseUrl ?? "").toLowerCase();
  if (lower.includes("mainnet")) return "mainnet";
  if (lower.includes("preprod") || lower.includes("preview") || lower.includes("testnet")) return "testnet";
  return null;
}
