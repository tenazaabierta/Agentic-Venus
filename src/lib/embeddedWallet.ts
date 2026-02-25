"use client";

import { generateMnemonic, mnemonicToEntropy } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";

const HARDENED_OFFSET = 0x80000000;
const CARDANO_MAINNET_ID = 1;

function harden(i: number): number {
  return i + HARDENED_OFFSET;
}

export type EmbeddedWalletResult = {
  mnemonic: string;
  address: string;
  stakeAddress: string;
};

export async function generateEmbeddedWallet(): Promise<EmbeddedWalletResult> {
  const Cardano = await import("@emurgo/cardano-serialization-lib-asmjs");

  const mnemonic = generateMnemonic(wordlist, 256);
  const entropy = mnemonicToEntropy(mnemonic, wordlist);
  const password = new Uint8Array();

  const root = Cardano.Bip32PrivateKey.from_bip39_entropy(entropy, password);
  const account = root
    .derive(harden(1852))
    .derive(harden(1815))
    .derive(harden(0));

  const payment = account.derive(0).derive(0).to_raw_key();
  const stake = account.derive(2).derive(0).to_raw_key();

  const paymentCred = Cardano.Credential.from_keyhash(payment.to_public().hash());
  const stakeCred = Cardano.Credential.from_keyhash(stake.to_public().hash());

  const baseAddress = Cardano.BaseAddress.new(CARDANO_MAINNET_ID, paymentCred, stakeCred)
    .to_address()
    .to_bech32();
  const rewardAddress = Cardano.RewardAddress.new(CARDANO_MAINNET_ID, stakeCred)
    .to_address()
    .to_bech32();

  return {
    mnemonic,
    address: baseAddress,
    stakeAddress: rewardAddress,
  };
}
