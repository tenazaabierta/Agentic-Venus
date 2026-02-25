"use client";

import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { generateEmbeddedWallet } from "./embeddedWallet";
import {
  clearActiveCredentialId,
  findSeedByWalletAddress,
  getActiveCredentialId,
  readSeedFromDeviceVault,
  saveSeedInDeviceVault,
  setActiveCredentialId,
} from "./deviceSeedVault";

type ApiError = {
  error?: string;
};

type SeedRecord = {
  address: string;
  mnemonic: string;
};

async function readError(res: Response): Promise<string> {
  const payload = await res.json().catch(() => null) as ApiError | null;
  return payload?.error ? String(payload.error) : `http_${res.status}`;
}

async function storeSeedBackupForCredential(credentialId: string, seed: SeedRecord): Promise<boolean> {
  const normalizedCredentialId = credentialId.trim();
  if (!normalizedCredentialId) return false;
  if (!seed.address.trim() || !seed.mnemonic.trim()) return false;
  const res = await fetch("/api/me/seed-backup/store", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      credentialId: normalizedCredentialId,
      walletAddress: seed.address.trim(),
      mnemonic: seed.mnemonic.trim(),
    }),
  });
  return res.ok;
}

async function revealSeedBackupForCredential(credentialId: string): Promise<SeedRecord | null> {
  const normalizedCredentialId = credentialId.trim();
  if (!normalizedCredentialId) return null;
  const res = await fetch("/api/me/seed-backup/reveal", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ credentialId: normalizedCredentialId }),
  });
  if (!res.ok) return null;
  const payload = await res.json().catch(() => null) as {
    mnemonic?: string;
    walletAddress?: string;
  } | null;
  const mnemonic = String(payload?.mnemonic ?? "").trim();
  const walletAddress = String(payload?.walletAddress ?? "").trim();
  if (!mnemonic || !walletAddress) return null;
  return { address: walletAddress, mnemonic };
}

export async function resolveLocalSeedForCredential(params: {
  credentialId: string;
  walletAddress?: string | null;
}): Promise<SeedRecord | null> {
  const credentialId = String(params.credentialId ?? "").trim();
  if (credentialId) {
    const byCredential = await readSeedFromDeviceVault(credentialId).catch(() => null);
    if (byCredential?.address && byCredential?.mnemonic) {
      return { address: byCredential.address, mnemonic: byCredential.mnemonic };
    }
  }
  const activeCredentialId = getActiveCredentialId();
  if (activeCredentialId) {
    const byActive = await readSeedFromDeviceVault(activeCredentialId).catch(() => null);
    if (byActive?.address && byActive?.mnemonic) {
      return { address: byActive.address, mnemonic: byActive.mnemonic };
    }
  }
  const walletAddress = String(params.walletAddress ?? "").trim();
  if (walletAddress) {
    const byWallet = await findSeedByWalletAddress(walletAddress).catch(() => null);
    if (byWallet?.address && byWallet?.mnemonic) {
      return { address: byWallet.address, mnemonic: byWallet.mnemonic };
    }
  }
  return null;
}

export async function recoverSeedToDevice(credentialId: string): Promise<SeedRecord | null> {
  const normalizedCredentialId = String(credentialId ?? "").trim();
  if (!normalizedCredentialId) return null;
  const backup = await revealSeedBackupForCredential(normalizedCredentialId).catch(() => null);
  if (!backup) return null;
  const saved = await saveSeedInDeviceVault(normalizedCredentialId, {
    address: backup.address,
    mnemonic: backup.mnemonic,
    savedAt: new Date().toISOString(),
  }).catch(() => false);
  if (!saved) return null;
  setActiveCredentialId(normalizedCredentialId);
  return backup;
}

export async function loginWithPasskey(identifier?: string): Promise<{ ok: true; redirectTo: string } | { ok: false; error: string }> {
  const optionsRes = await fetch("/api/auth/passkey/login/options", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identifier: identifier?.trim() || "" }),
  });
  if (!optionsRes.ok) {
    return { ok: false, error: await readError(optionsRes) };
  }

  const options = await optionsRes.json();
  const assertion = await startAuthentication(options);

  const verifyRes = await fetch("/api/auth/passkey/login/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(assertion),
  });
  if (!verifyRes.ok) {
    return { ok: false, error: await readError(verifyRes) };
  }

  const verifyPayload = await verifyRes.json() as { redirectTo?: string; credentialId?: string };
  const credentialId = String(verifyPayload.credentialId ?? assertion.id ?? "").trim();
  if (credentialId) {
    setActiveCredentialId(credentialId);
  } else {
    clearActiveCredentialId();
  }
  return {
    ok: true,
    redirectTo: verifyPayload.redirectTo || "/dashboard",
  };
}

export async function registerPasskeyForCurrentUser(): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const optionsRes = await fetch("/api/me/passkeys/register/options", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  if (!optionsRes.ok) {
    return { ok: false, error: await readError(optionsRes) };
  }

  const options = await optionsRes.json();
  const attestation = await startRegistration(options);

  const verifyRes = await fetch("/api/me/passkeys/register/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(attestation),
  });
  if (!verifyRes.ok) {
    return { ok: false, error: await readError(verifyRes) };
  }

  const payload = await verifyRes.json() as { count?: number };
  return { ok: true, count: Number(payload.count ?? 0) };
}

type PasskeySignupInput = {
  phone?: string;
  name?: string;
  username?: string;
  referralCode?: string;
};

export async function createAccountWithPasskey(input: PasskeySignupInput): Promise<
  | { ok: true; redirectTo: string }
  | { ok: false; error: string }
> {
  const referralCode = String(input.referralCode ?? "").trim();
  if (!referralCode) {
    return { ok: false, error: "invitation_required" };
  }

  const wallet = await generateEmbeddedWallet();

  const optionsRes = await fetch("/api/auth/passkey/register/options", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      phone: input.phone ?? "",
      name: input.name ?? "",
      username: input.username ?? "",
      referralCode,
      walletAddress: wallet.address,
    }),
  });
  if (!optionsRes.ok) {
    return { ok: false, error: await readError(optionsRes) };
  }

  const options = await optionsRes.json();
  const attestation = await startRegistration(options);

  const verifyRes = await fetch("/api/auth/passkey/register/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(attestation),
  });
  if (!verifyRes.ok) {
    return { ok: false, error: await readError(verifyRes) };
  }

  const payload = await verifyRes.json() as { credentialId?: string; redirectTo?: string };
  if (payload.credentialId) {
    const credentialId = String(payload.credentialId).trim();
    const seedRecord = {
      address: wallet.address,
      mnemonic: wallet.mnemonic,
      savedAt: new Date().toISOString(),
    };
    const saved = await saveSeedInDeviceVault(credentialId, seedRecord).catch(() => false);
    if (saved) {
      setActiveCredentialId(credentialId);
      await storeSeedBackupForCredential(credentialId, {
        address: wallet.address,
        mnemonic: wallet.mnemonic,
      }).catch(() => undefined);
    } else {
      clearActiveCredentialId();
      return { ok: false, error: "secure_seed_vault_unavailable" };
    }
  }

  return {
    ok: true,
    redirectTo: payload.redirectTo || "/dashboard",
  };
}

export async function authenticatePasskeyForAction(
  identifier: string,
  opts?: { requireLocalSeed?: boolean; walletAddress?: string | null },
): Promise<
  | { ok: true; credentialId: string }
  | { ok: false; error: string }
> {
  const normalizedIdentifier = identifier.trim();
  if (!normalizedIdentifier) {
    return { ok: false, error: "passkey_identifier_required" };
  }
  const optionsRes = await fetch("/api/auth/passkey/login/options", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identifier: normalizedIdentifier }),
  });
  if (!optionsRes.ok) {
    return { ok: false, error: await readError(optionsRes) };
  }

  const options = await optionsRes.json();
  const assertion = await startAuthentication(options);
  const verifyRes = await fetch("/api/auth/passkey/login/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(assertion),
  });
  if (!verifyRes.ok) {
    return { ok: false, error: await readError(verifyRes) };
  }

  const verifyPayload = await verifyRes.json() as { credentialId?: string };
  const credentialId = String(verifyPayload.credentialId ?? assertion.id ?? "").trim();
  if (!credentialId) {
    return { ok: false, error: "credential_missing" };
  }

  setActiveCredentialId(credentialId);
  if (opts?.requireLocalSeed) {
    const seedRecord = await resolveLocalSeedForCredential({
      credentialId,
      walletAddress: opts.walletAddress,
    }).catch(() => null);
    if (!seedRecord?.mnemonic) {
      return { ok: false, error: "seed_not_found_on_device" };
    }
  }

  return { ok: true, credentialId };
}
