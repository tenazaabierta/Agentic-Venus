"use client";

type SeedVaultRecord = {
  address: string;
  mnemonic: string;
  savedAt: string;
};

type StoredSeedCipher = {
  credentialId: string;
  walletAddress: string;
  ivB64: string;
  ctB64: string;
  savedAt: string;
  updatedAt: string;
};

type StoredMasterKey = {
  id: string;
  key: CryptoKey;
  createdAt: string;
};

const DB_NAME = "cashbridge_secure_seed_vault";
const DB_VERSION = 1;
const STORE_KEYS = "vault_keys";
const STORE_SEEDS = "vault_seeds";
const MASTER_KEY_ID = "seed_master_v1";
const ACTIVE_CREDENTIAL_KEY = "cashbridge_active_credential_id";
const LEGACY_KEY_PREFIX = "cashbridge_seed_vault:";
const AES_GCM_IV_BYTES = 12;

let dbPromise: Promise<IDBDatabase> | null = null;

function isBrowserReady(): boolean {
  return typeof window !== "undefined"
    && typeof window.indexedDB !== "undefined"
    && !!window.crypto?.subtle;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return window.btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = window.atob(value);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function decodeSeedPayload(payload: string): SeedVaultRecord | null {
  try {
    const parsed = JSON.parse(payload) as Partial<SeedVaultRecord>;
    const address = String(parsed.address ?? "").trim();
    const mnemonic = String(parsed.mnemonic ?? "").trim();
    const savedAt = String(parsed.savedAt ?? "").trim() || new Date().toISOString();
    if (!address || !mnemonic) return null;
    return { address, mnemonic, savedAt };
  } catch {
    return null;
  }
}

function decodeLegacyLocalRecord(payload: string): SeedVaultRecord | null {
  try {
    const binary = window.atob(payload);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return decodeSeedPayload(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

function openDatabase(): Promise<IDBDatabase> {
  if (!isBrowserReady()) {
    return Promise.reject(new Error("secure_seed_vault_unavailable"));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KEYS)) {
        db.createObjectStore(STORE_KEYS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_SEEDS)) {
        const seeds = db.createObjectStore(STORE_SEEDS, { keyPath: "credentialId" });
        seeds.createIndex("walletAddress", "walletAddress", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("secure_seed_vault_open_failed"));
  });
  return dbPromise;
}

function txRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("secure_seed_vault_tx_failed"));
  });
}

async function getMasterKey(db: IDBDatabase): Promise<CryptoKey> {
  const readTx = db.transaction(STORE_KEYS, "readonly");
  const readStore = readTx.objectStore(STORE_KEYS);
  const existing = await txRequest(readStore.get(MASTER_KEY_ID)) as StoredMasterKey | undefined;
  if (existing?.key) return existing.key;

  const key = await window.crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const writeTx = db.transaction(STORE_KEYS, "readwrite");
  const writeStore = writeTx.objectStore(STORE_KEYS);
  await txRequest(writeStore.put({
    id: MASTER_KEY_ID,
    key,
    createdAt: new Date().toISOString(),
  } satisfies StoredMasterKey));
  return key;
}

async function encryptRecord(key: CryptoKey, record: SeedVaultRecord): Promise<{ ivB64: string; ctB64: string }> {
  const iv = window.crypto.getRandomValues(new Uint8Array(AES_GCM_IV_BYTES));
  const plaintext = new TextEncoder().encode(JSON.stringify(record));
  const cipher = await window.crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  return {
    ivB64: toBase64(iv),
    ctB64: toBase64(new Uint8Array(cipher)),
  };
}

async function decryptRecord(key: CryptoKey, cipher: StoredSeedCipher): Promise<SeedVaultRecord | null> {
  try {
    const iv = fromBase64(cipher.ivB64);
    const ct = fromBase64(cipher.ctB64);
    const plaintext = await window.crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      key,
      ct,
    );
    return decodeSeedPayload(new TextDecoder().decode(plaintext));
  } catch {
    return null;
  }
}

async function readStoredCipherByCredential(credentialId: string): Promise<StoredSeedCipher | null> {
  if (!isBrowserReady()) return null;
  const id = credentialId.trim();
  if (!id) return null;
  const db = await openDatabase();
  const tx = db.transaction(STORE_SEEDS, "readonly");
  const store = tx.objectStore(STORE_SEEDS);
  const row = await txRequest(store.get(id)) as StoredSeedCipher | undefined;
  if (row) return row;

  // One-time legacy migration from old localStorage payload.
  const legacyRaw = window.localStorage.getItem(`${LEGACY_KEY_PREFIX}${id}`);
  if (!legacyRaw) return null;
  const legacy = decodeLegacyLocalRecord(legacyRaw);
  if (!legacy) {
    window.localStorage.removeItem(`${LEGACY_KEY_PREFIX}${id}`);
    return null;
  }
  await saveSeedInDeviceVault(id, legacy).catch(() => undefined);
  window.localStorage.removeItem(`${LEGACY_KEY_PREFIX}${id}`);
  const migrated = await txRequest(store.get(id)) as StoredSeedCipher | undefined;
  return migrated ?? null;
}

export async function saveSeedInDeviceVault(credentialId: string, record: SeedVaultRecord): Promise<boolean> {
  if (!isBrowserReady()) return false;
  const id = credentialId.trim();
  const address = record.address.trim();
  const mnemonic = record.mnemonic.trim();
  if (!id || !address || !mnemonic) return false;

  const db = await openDatabase();
  const key = await getMasterKey(db);
  const encrypted = await encryptRecord(key, {
    address,
    mnemonic,
    savedAt: record.savedAt || new Date().toISOString(),
  });

  const tx = db.transaction(STORE_SEEDS, "readwrite");
  const store = tx.objectStore(STORE_SEEDS);
  await txRequest(store.put({
    credentialId: id,
    walletAddress: address,
    ivB64: encrypted.ivB64,
    ctB64: encrypted.ctB64,
    savedAt: record.savedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } satisfies StoredSeedCipher));
  window.localStorage.removeItem(`${LEGACY_KEY_PREFIX}${id}`);
  return true;
}

export async function hasSeedInDeviceVault(credentialId: string): Promise<boolean> {
  const cipher = await readStoredCipherByCredential(credentialId).catch(() => null);
  return Boolean(cipher);
}

export function setActiveCredentialId(credentialId: string): void {
  if (typeof window === "undefined") return;
  const id = credentialId.trim();
  if (!id) return;
  window.localStorage.setItem(ACTIVE_CREDENTIAL_KEY, id);
}

export function clearActiveCredentialId(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(ACTIVE_CREDENTIAL_KEY);
}

export function getActiveCredentialId(): string | null {
  if (typeof window === "undefined") return null;
  const id = window.localStorage.getItem(ACTIVE_CREDENTIAL_KEY);
  return id && id.trim() ? id.trim() : null;
}

export async function readSeedFromDeviceVault(credentialId: string): Promise<SeedVaultRecord | null> {
  const cipher = await readStoredCipherByCredential(credentialId).catch(() => null);
  if (!cipher) return null;
  const db = await openDatabase();
  const key = await getMasterKey(db);
  return decryptRecord(key, cipher);
}

export async function findSeedByWalletAddress(address: string): Promise<SeedVaultRecord | null> {
  if (!isBrowserReady()) return null;
  const wallet = address.trim();
  if (!wallet) return null;
  const db = await openDatabase();
  const key = await getMasterKey(db);
  const tx = db.transaction(STORE_SEEDS, "readonly");
  const store = tx.objectStore(STORE_SEEDS);
  const records = await txRequest(store.getAll()) as StoredSeedCipher[];
  for (const record of records) {
    if (String(record.walletAddress ?? "").trim() !== wallet) continue;
    const decrypted = await decryptRecord(key, record);
    if (decrypted?.address === wallet && decrypted.mnemonic) {
      return decrypted;
    }
  }
  return null;
}
