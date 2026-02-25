export type DecodedWithdrawTxSummary = {
  txHash: string;
  signerKeyHashes: Set<string>;
  lybiByAddress: Map<string, bigint>;
};

async function loadCardano() {
  const CardanoModule = await import("@emurgo/cardano-serialization-lib-asmjs");
  return (CardanoModule as any).default ?? CardanoModule;
}

function normalizeAddress(value: string): string {
  return value.trim().toLowerCase();
}

function hexToBytes(hex: string): Uint8Array | null {
  const clean = String(hex ?? "").trim();
  if (!/^[0-9a-f]*$/i.test(clean) || clean.length % 2 !== 0) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < clean.length; i += 2) {
    out[i / 2] = Number.parseInt(clean.slice(i, i + 2), 16);
  }
  return out;
}

function getAssetQuantityFromValue(Cardano: any, value: any, assetUnit: string): bigint {
  if (!assetUnit || assetUnit.length < 56) return 0n;
  const policyHex = assetUnit.slice(0, 56);
  const assetNameHex = assetUnit.slice(56);
  const assetNameBytes = hexToBytes(assetNameHex);
  if (!assetNameBytes) return 0n;

  try {
    const multiasset = value.multiasset();
    if (!multiasset) return 0n;
    const scriptHash = Cardano.ScriptHash.from_hex(policyHex);
    const assets = multiasset.get(scriptHash);
    if (!assets) return 0n;
    const assetName = Cardano.AssetName.new(assetNameBytes);
    const amount = assets.get(assetName);
    if (!amount) return 0n;
    return BigInt(amount.to_str());
  } catch {
    return 0n;
  }
}

export async function decodeSignedWithdrawTxSummary(
  txHex: string,
  lybiAssetUnit: string,
): Promise<DecodedWithdrawTxSummary | null> {
  try {
    const Cardano = await loadCardano();
    const txBytes = Buffer.from(txHex, "hex");
    const tx = Cardano.Transaction.from_bytes(txBytes);
    const body = tx.body();

    let txHash = "";
    try {
      txHash = String(Cardano.hash_transaction(body).to_hex()).toLowerCase();
    } catch {
      txHash = String(
        Cardano.FixedTransaction.from_bytes(tx.to_bytes()).transaction_hash().to_hex(),
      ).toLowerCase();
    }
    if (!txHash) return null;

    const lybiByAddress = new Map<string, bigint>();
    const outputs = body.outputs();
    for (let i = 0; i < outputs.len(); i += 1) {
      const out = outputs.get(i);
      const address = normalizeAddress(String(out.address().to_bech32()));
      const qty = getAssetQuantityFromValue(Cardano, out.amount(), lybiAssetUnit);
      if (qty <= 0n) continue;
      lybiByAddress.set(address, (lybiByAddress.get(address) ?? 0n) + qty);
    }

    const signerKeyHashes = new Set<string>();
    const witnessSet = tx.witness_set();
    const vkeys = witnessSet?.vkeys();
    if (vkeys) {
      for (let i = 0; i < vkeys.len(); i += 1) {
        const witness = vkeys.get(i);
        const keyHash = String(witness.vkey().public_key().hash().to_hex()).toLowerCase();
        if (keyHash) signerKeyHashes.add(keyHash);
      }
    }

    return { txHash, signerKeyHashes, lybiByAddress };
  } catch {
    return null;
  }
}

export async function extractPaymentKeyHash(address: string): Promise<string | null> {
  try {
    const Cardano = await loadCardano();
    const parsed = Cardano.Address.from_bech32(address);
    const base = parsed.as_base();
    if (base) {
      const keyHash = base.payment_cred().to_keyhash();
      return keyHash ? String(keyHash.to_hex()).toLowerCase() : null;
    }
    const enterprise = parsed.as_enterprise();
    if (enterprise) {
      const keyHash = enterprise.payment_cred().to_keyhash();
      return keyHash ? String(keyHash.to_hex()).toLowerCase() : null;
    }
    return null;
  } catch {
    return null;
  }
}
