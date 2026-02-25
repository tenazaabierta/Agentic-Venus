import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decryptSeedMnemonicForUser,
  encryptSeedMnemonicForUser,
} from "../../src/lib/seedBackup";

const ORIGINAL_SEED_BACKUP_SECRET = process.env.SEED_BACKUP_SECRET;

const MNEMONIC = [
  "abandon", "ability", "able", "about", "above", "absent",
  "absorb", "abstract", "absurd", "abuse", "access", "accident",
  "account", "accuse", "achieve", "acid", "acoustic", "acquire",
  "across", "act", "action", "actor", "actress", "actual",
].join(" ");

// SEED_BACKUP_SECRET must be ≥32 chars per the updated minimum.
const TEST_SEED_BACKUP_SECRET = ["seed", "backup", "secret", "for", "tests", "123456789"].join("-");

function withBackupSecret(fn: () => void): void {
  process.env.SEED_BACKUP_SECRET = TEST_SEED_BACKUP_SECRET;
  try {
    fn();
  } finally {
    process.env.SEED_BACKUP_SECRET = ORIGINAL_SEED_BACKUP_SECRET;
  }
}

test("seed backup encryption round-trip restores original mnemonic", () => {
  withBackupSecret(() => {
    const encrypted = encryptSeedMnemonicForUser(7, MNEMONIC);
    const decrypted = decryptSeedMnemonicForUser(7, encrypted);
    assert.equal(decrypted, MNEMONIC);
  });
});

test("seed backup ciphertext cannot be decrypted by a different user id", () => {
  withBackupSecret(() => {
    const encrypted = encryptSeedMnemonicForUser(7, MNEMONIC);
    const decrypted = decryptSeedMnemonicForUser(8, encrypted);
    assert.equal(decrypted, null);
  });
});

test("seed backup decryption rejects tampered payload", () => {
  withBackupSecret(() => {
    const encrypted = encryptSeedMnemonicForUser(7, MNEMONIC);
    const tampered = `${encrypted.slice(0, -1)}${encrypted.endsWith("a") ? "b" : "a"}`;
    const decrypted = decryptSeedMnemonicForUser(7, tampered);
    assert.equal(decrypted, null);
  });
});
