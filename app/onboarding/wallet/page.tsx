"use client";

import { useEffect, useMemo, useState } from "react";
import { LanguageToggle } from "../../components/LanguageToggle";
import { useLanguage } from "../../components/useLanguage";
import { generateEmbeddedWallet } from "@/lib/embeddedWallet";

type MePayload = {
  user?: {
    id: number;
  };
  wallet?: string | null;
};

function randomConfirmIndexes(wordsCount: number): [number, number] {
  const first = Math.max(1, Math.floor(Math.random() * wordsCount));
  let second = Math.max(1, Math.floor(Math.random() * wordsCount));
  if (second === first) second = first === wordsCount ? first - 1 : first + 1;
  return [first, second];
}

export default function WalletOnboardingPage() {
  const { lang, setLang, t } = useLanguage();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [existingWallet, setExistingWallet] = useState<string | null>(null);
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [mnemonic, setMnemonic] = useState<string>("");
  const [confirmA, setConfirmA] = useState("");
  const [confirmB, setConfirmB] = useState("");
  const [confirmIndexes, setConfirmIndexes] = useState<[number, number]>([3, 9]);

  const words = useMemo(() => mnemonic.trim().split(/\s+/).filter(Boolean), [mnemonic]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await fetch("/api/me", { cache: "no-store" });
        if (res.status === 401 || res.status === 403) {
          window.location.href = "/login";
          return;
        }
        if (!res.ok) return;
        const me = await res.json() as MePayload;
        if (cancelled) return;
        if (me.wallet) {
          setExistingWallet(String(me.wallet));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const onGenerate = async () => {
    setLoading(true);
    setMsg(null);
    try {
      const wallet = await generateEmbeddedWallet();
      setMnemonic(wallet.mnemonic);
      setWalletAddress(wallet.address);
      setConfirmA("");
      setConfirmB("");
      setConfirmIndexes(randomConfirmIndexes(wallet.mnemonic.split(" ").length));
    } catch (err) {
      const detail = err instanceof Error ? err.message : "wallet_generation_failed";
      setMsg(detail);
    } finally {
      setLoading(false);
    }
  };

  const onCopy = async () => {
    if (!mnemonic) return;
    await navigator.clipboard.writeText(mnemonic);
    setMsg(t.walletSetup.copied);
  };

  const confirmed = useMemo(() => {
    if (!words.length) return false;
    const wA = words[confirmIndexes[0] - 1] || "";
    const wB = words[confirmIndexes[1] - 1] || "";
    return confirmA.trim().toLowerCase() === wA.toLowerCase()
      && confirmB.trim().toLowerCase() === wB.toLowerCase();
  }, [confirmA, confirmB, confirmIndexes, words]);

  const onSaveWallet = async () => {
    if (!walletAddress || !confirmed) return;
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch("/api/me/wallet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          address: walletAddress,
          type: "EMBEDDED_LOCAL",
        }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null) as { error?: string } | null;
        setMsg(payload?.error || "wallet_save_failed");
        return;
      }
      window.location.href = "/dashboard";
    } finally {
      setSaving(false);
    }
  };

  if (existingWallet) {
    return (
      <div className="auth-page">
        <div className="auth-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <span className="auth-logo" style={{ marginBottom: 0 }}>{t.appName}</span>
            <LanguageToggle lang={lang} setLang={setLang} />
          </div>
          <p className="auth-subtitle">{t.walletSetup.existingWallet}</p>
          <p className="mono text-sm" style={{ marginBottom: 16 }}>{existingWallet}</p>
          <button className="btn btn-primary btn-full" onClick={() => { window.location.href = "/dashboard"; }}>
            {t.walletSetup.continue}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <span className="auth-logo" style={{ marginBottom: 0 }}>{t.appName}</span>
          <LanguageToggle lang={lang} setLang={setLang} />
        </div>
        <h3 className="auth-form-title" style={{ marginBottom: 8 }}>{t.walletSetup.title}</h3>
        <p className="auth-subtitle" style={{ marginBottom: 16 }}>{t.walletSetup.subtitle}</p>
        {!mnemonic && (
          <button className="btn btn-primary btn-full" onClick={onGenerate} disabled={loading}>
            {loading ? t.walletSetup.saving : t.walletSetup.generate}
          </button>
        )}
        {mnemonic && (
          <div className="wallet-setup">
            <p className="field-label">{t.walletSetup.mnemonicTitle}</p>
            <p className="muted text-xs" style={{ marginBottom: 8 }}>{t.walletSetup.mnemonicHint}</p>
            <div className="wallet-setup__words">
              {words.map((w, idx) => (
                <div className="wallet-setup__word" key={`${idx}-${w}`}>
                  <span>{idx + 1}.</span> <strong>{w}</strong>
                </div>
              ))}
            </div>
            <div className="settings-actions" style={{ marginTop: 10 }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onCopy}>{t.walletSetup.copy}</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onGenerate}>{t.walletSetup.regenerate}</button>
            </div>

            <div style={{ marginTop: 16 }}>
              <p className="field-label">{t.walletSetup.confirmTitle}</p>
              <p className="muted text-xs">{t.walletSetup.confirmHint}</p>
              <div className="wallet-setup__confirm">
                <input
                  className="input"
                  value={confirmA}
                  onChange={(e) => setConfirmA(e.target.value)}
                  placeholder={`${t.walletSetup.confirmWord} #${confirmIndexes[0]}`}
                />
                <input
                  className="input"
                  value={confirmB}
                  onChange={(e) => setConfirmB(e.target.value)}
                  placeholder={`${t.walletSetup.confirmWord} #${confirmIndexes[1]}`}
                />
              </div>
            </div>

            <p className="muted text-xs" style={{ marginTop: 12 }}>{t.walletSetup.warning}</p>
            <button
              className="btn btn-primary btn-full"
              style={{ marginTop: 12 }}
              onClick={onSaveWallet}
              disabled={!confirmed || saving || !walletAddress}
            >
              {saving ? t.walletSetup.saving : t.walletSetup.saveAndContinue}
            </button>
          </div>
        )}
        {loading && !mnemonic && <p className="muted">{t.walletSetup.saving}</p>}
        {msg && <p className="muted text-sm" style={{ marginTop: 10 }}>{msg}</p>}
      </div>
    </div>
  );
}
