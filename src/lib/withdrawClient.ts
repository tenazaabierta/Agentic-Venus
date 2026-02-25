"use client";

import { mnemonicToEntropy } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";

type AddressAmount = { unit: string; quantity: string };
type WithdrawUtxo = {
  txHash: string;
  outputIndex: number;
  amounts: AddressAmount[];
};

export type WithdrawContextPayload = {
  intentId: string;
  walletAddress: string;
  toAddress: string;
  lybiAssetUnit: string;
  lybiDecimals: number;
  amountRaw: string;
  availableRaw?: string;
  availableAdaLovelace?: string;
  requiredAdaLovelace?: string;
  ttl: string;
  protocol: {
    minFeeA: string;
    minFeeB: string;
    keyDeposit: string;
    poolDeposit: string;
    maxTxSize: number;
    maxValueSize: number;
    coinsPerUtxoByte: string;
  };
  utxos: WithdrawUtxo[];
};

const HARDENED_OFFSET = 0x80000000;

function harden(i: number): number {
  return i + HARDENED_OFFSET;
}

function hexToBytes(hex: string): Uint8Array | null {
  const clean = String(hex ?? "").trim();
  if (!/^[0-9a-f]*$/i.test(clean)) return null;
  if (clean.length % 2 !== 0) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < clean.length; i += 2) {
    out[i / 2] = Number.parseInt(clean.slice(i, i + 2), 16);
  }
  return out;
}

function addAssetToValue(Cardano: any, value: any, unit: string, quantity: string): void {
  if (!unit || unit === "lovelace") return;
  if (!quantity || quantity === "0") return;
  if (unit.length < 56) return;
  const policyHex = unit.slice(0, 56);
  const assetNameHex = unit.slice(56);
  if (!policyHex) return;
  const assetNameBytes = hexToBytes(assetNameHex);
  if (!assetNameBytes) return;

  const ma = value.multiasset() ?? Cardano.MultiAsset.new();
  const scriptHash = Cardano.ScriptHash.from_hex(policyHex);
  const assetName = Cardano.AssetName.new(assetNameBytes);
  ma.set_asset(scriptHash, assetName, Cardano.BigNum.from_str(quantity));
  value.set_multiasset(ma);
}

function valueFromAmounts(Cardano: any, amounts: AddressAmount[]): any {
  const lovelace = amounts.find((a) => a.unit === "lovelace")?.quantity ?? "0";
  const value = Cardano.Value.new(Cardano.BigNum.from_str(lovelace));
  for (const amount of amounts) {
    addAssetToValue(Cardano, value, String(amount.unit ?? ""), String(amount.quantity ?? "0"));
  }
  return value;
}

function buildWithdrawOutputValue(Cardano: any, lybiAssetUnit: string, amountRaw: string, minAda: string): any {
  const value = Cardano.Value.new(Cardano.BigNum.from_str(minAda));
  addAssetToValue(Cardano, value, lybiAssetUnit, amountRaw);
  return value;
}

function normalizeCoinsPerUtxoByte(raw: string): string {
  const clean = String(raw ?? "").trim();
  if (!/^\d+$/.test(clean)) return "4310";
  try {
    const parsed = BigInt(clean);
    if (parsed <= 0n) return "4310";
    if (parsed > 10_000n) {
      const converted = parsed / 8n;
      return converted > 0n ? converted.toString() : "4310";
    }
    return parsed.toString();
  } catch {
    return "4310";
  }
}

export async function buildSignedLybiWithdrawTx(
  mnemonic: string,
  ctx: WithdrawContextPayload,
): Promise<string> {
  const CardanoModule = await import("@emurgo/cardano-serialization-lib-asmjs");
  const Cardano: any = (CardanoModule as any).default ?? CardanoModule;

  const entropy = mnemonicToEntropy(mnemonic.trim(), wordlist);
  const root = Cardano.Bip32PrivateKey.from_bip39_entropy(entropy, new Uint8Array());
  const paymentPrv = root
    .derive(harden(1852))
    .derive(harden(1815))
    .derive(harden(0))
    .derive(0)
    .derive(0)
    .to_raw_key();

  const coinsPerUtxoByte = normalizeCoinsPerUtxoByte(ctx.protocol.coinsPerUtxoByte);

  const cfg = Cardano.TransactionBuilderConfigBuilder.new()
    .fee_algo(
      Cardano.LinearFee.new(
        Cardano.BigNum.from_str(ctx.protocol.minFeeA),
        Cardano.BigNum.from_str(ctx.protocol.minFeeB),
      ),
    )
    .coins_per_utxo_byte(Cardano.BigNum.from_str(coinsPerUtxoByte))
    .key_deposit(Cardano.BigNum.from_str(ctx.protocol.keyDeposit))
    .pool_deposit(Cardano.BigNum.from_str(ctx.protocol.poolDeposit))
    .max_value_size(Number(ctx.protocol.maxValueSize))
    .max_tx_size(Number(ctx.protocol.maxTxSize))
    .build();

  const txBuilder = Cardano.TransactionBuilder.new(cfg);
  const walletAddress = Cardano.Address.from_bech32(ctx.walletAddress);
  const toAddress = Cardano.Address.from_bech32(ctx.toAddress);

  const draftOutValue = buildWithdrawOutputValue(Cardano, ctx.lybiAssetUnit, ctx.amountRaw, "0");
  const draftOut = Cardano.TransactionOutput.new(toAddress, draftOutValue);
  let minAda: any;
  try {
    minAda = Cardano.min_ada_for_output(
      draftOut,
      Cardano.DataCost.new_coins_per_byte(Cardano.BigNum.from_str(coinsPerUtxoByte)),
    );
  } catch {
    minAda = Cardano.min_ada_for_output(draftOut, Cardano.BigNum.from_str(coinsPerUtxoByte));
  }
  const outValue = buildWithdrawOutputValue(Cardano, ctx.lybiAssetUnit, ctx.amountRaw, minAda.to_str());
  txBuilder.add_output(Cardano.TransactionOutput.new(toAddress, outValue));

  const unspent = Cardano.TransactionUnspentOutputs.new();
  for (const u of ctx.utxos) {
    const input = Cardano.TransactionInput.new(
      Cardano.TransactionHash.from_hex(u.txHash),
      Number(u.outputIndex),
    );
    const outputValue = valueFromAmounts(Cardano, u.amounts ?? []);
    const output = Cardano.TransactionOutput.new(walletAddress, outputValue);
    unspent.add(Cardano.TransactionUnspentOutput.new(input, output));
  }

  txBuilder.add_inputs_from(unspent, Cardano.CoinSelectionStrategyCIP2.LargestFirstMultiAsset);
  txBuilder.set_ttl_bignum(Cardano.BigNum.from_str(ctx.ttl));
  txBuilder.add_change_if_needed(walletAddress);

  const body = txBuilder.build();
  let txHash: any;
  if (typeof Cardano.hash_transaction === "function") {
    txHash = Cardano.hash_transaction(body);
  } else {
    const unsignedTx = Cardano.Transaction.new(body, Cardano.TransactionWitnessSet.new());
    const fixedUnsignedTx = Cardano.FixedTransaction.from_bytes(unsignedTx.to_bytes());
    txHash = fixedUnsignedTx.transaction_hash();
  }
  const witness = Cardano.make_vkey_witness(txHash, paymentPrv);
  const witnesses = Cardano.Vkeywitnesses.new();
  witnesses.add(witness);
  const witnessSet = Cardano.TransactionWitnessSet.new();
  witnessSet.set_vkeys(witnesses);

  const tx = Cardano.Transaction.new(body, witnessSet);
  return tx.to_hex();
}
