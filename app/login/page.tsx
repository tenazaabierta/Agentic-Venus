"use client";

import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { LanguageToggle } from "../components/LanguageToggle";
import { useLanguage } from "../components/useLanguage";
import { createAccountWithPasskey, loginWithPasskey } from "@/lib/passkeyClient";

const DEFAULT_LOGIN_APY_ANNUAL = 0.0577;

function normalizeInvitationCode(raw: string): string {
  const value = raw.trim();
  if (!value) return "";
  try {
    const url = new URL(value);
    const ref = url.searchParams.get("ref");
    if (ref) return ref.trim();
  } catch {
    // ignore URL parse failures
  }
  return value.replace(/^cardano:/i, "").trim();
}

export default function LoginPage() {
  const { lang, setLang, t } = useLanguage();
  const [inviteCode, setInviteCode] = useState("");
  const [apyAnnual, setApyAnnual] = useState<number | null>(DEFAULT_LOGIN_APY_ANNUAL);
  const [passkeyMsg, setPasskeyMsg] = useState<string | null>(null);
  const [signInBusy, setSignInBusy] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createFlowOpen, setCreateFlowOpen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  const [scanUploadBusy, setScanUploadBusy] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scanLoopTimerRef = useRef<number | null>(null);

  const stopScanner = () => {
    if (scanLoopTimerRef.current !== null) {
      window.clearTimeout(scanLoopTimerRef.current);
      scanLoopTimerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
  };

  const decodeQrFromVideoFrame = (video: HTMLVideoElement): string => {
    if (video.videoWidth < 2 || video.videoHeight < 2) return "";
    if (!canvasRef.current) {
      canvasRef.current = document.createElement("canvas");
    }
    const canvas = canvasRef.current;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const decoded = jsQR(frame.data, frame.width, frame.height, { inversionAttempts: "attemptBoth" });
    return String(decoded?.data ?? "").trim();
  };

  const decodeQrFromFile = async (file: File): Promise<string> => {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const node = new Image();
        node.onload = () => resolve(node);
        node.onerror = () => reject(new Error("qr_image_load_failed"));
        node.src = objectUrl;
      });
      if (!canvasRef.current) {
        canvasRef.current = document.createElement("canvas");
      }
      const canvas = canvasRef.current;
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return "";
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const decoded = jsQR(frame.data, frame.width, frame.height, { inversionAttempts: "attemptBoth" });
      return String(decoded?.data ?? "").trim();
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const fromQuery = normalizeInvitationCode(url.searchParams.get("ref") ?? "");
    if (fromQuery) setInviteCode(fromQuery);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/lybi-price");
        if (!res.ok) return;
        const payload = await res.json() as { apr?: number | null };
        const apr = Number(payload?.apr ?? NaN);
        if (active && Number.isFinite(apr) && apr > 0) {
          setApyAnnual(apr);
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!scannerOpen) {
      stopScanner();
      return;
    }

    let cancelled = false;
    const maybeBarcodeDetector = (window as unknown as { BarcodeDetector?: new (...args: any[]) => any }).BarcodeDetector;
    if (!navigator.mediaDevices?.getUserMedia) {
      setScanMsg(t.login.scanUnsupported);
      return;
    }
    const detector = maybeBarcodeDetector
      ? new maybeBarcodeDetector({ formats: ["qr_code"] })
      : null;

    const start = async () => {
      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: "environment" } },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }
        if (cancelled) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }

        const scanStep = async () => {
          if (cancelled || !scannerOpen) return;
          try {
            const video = videoRef.current;
            if (video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
              let first = "";
              if (detector) {
                const codes = await detector.detect(video);
                first = Array.isArray(codes) && codes.length > 0
                  ? String(codes[0]?.rawValue ?? "").trim()
                  : "";
              }
              if (!first) {
                first = decodeQrFromVideoFrame(video);
              }
              if (first) {
                const normalized = normalizeInvitationCode(first);
                if (normalized) {
                  setInviteCode(normalized);
                  setScanMsg(t.login.scanCodeDetected);
                  setScannerOpen(false);
                  return;
                }
              }
            }
          } catch {
            // continue scanning
          }
          scanLoopTimerRef.current = window.setTimeout(scanStep, 300);
        };

        setScanMsg(t.login.scanNoCode);
        void scanStep();
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        if (name === "NotAllowedError" || name === "SecurityError") {
          setScanMsg(t.login.scanPermissionDenied);
          return;
        }
        setScanMsg(t.login.scanUnsupported);
      }
    };

    void start();
    return () => {
      cancelled = true;
      stopScanner();
    };
  }, [
    scannerOpen,
    t.login.scanCodeDetected,
    t.login.scanNoCode,
    t.login.scanPermissionDenied,
    t.login.scanUnsupported,
  ]);

  const onUploadScan = async (file: File | null) => {
    if (!file) return;
    setScanUploadBusy(true);
    setScanMsg(t.login.scanUploading);
    try {
      const raw = await decodeQrFromFile(file);
      const normalized = normalizeInvitationCode(raw);
      if (normalized) {
        setInviteCode(normalized);
        setScanMsg(t.login.scanCodeDetected);
        setScannerOpen(false);
        return;
      }
      setScanMsg(t.login.scanNoCode);
    } catch {
      setScanMsg(t.login.scanNoCode);
    } finally {
      setScanUploadBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const onPasskeySignIn = async () => {
    setSignInBusy(true);
    setPasskeyMsg(null);
    try {
      const result = await loginWithPasskey();
      if (!result.ok) {
        setPasskeyMsg(`${t.login.passkeyError}: ${result.error}`);
        return;
      }
      window.location.href = result.redirectTo;
    } catch (err) {
      const message = err instanceof Error ? err.message : t.messages.error;
      setPasskeyMsg(`${t.login.passkeyError}: ${message}`);
    } finally {
      setSignInBusy(false);
    }
  };

  const onCreate = async () => {
    setPasskeyMsg(null);
    const invitation = normalizeInvitationCode(inviteCode);
    if (!invitation) {
      setPasskeyMsg(t.login.invitationRequired);
      return;
    }
    setCreateBusy(true);
    try {
      const result = await createAccountWithPasskey({
        referralCode: invitation,
      });
      if (!result.ok) {
        setPasskeyMsg(`${t.login.passkeyError}: ${result.error}`);
        return;
      }
      window.location.href = result.redirectTo;
    } catch (err) {
      const message = err instanceof Error ? err.message : t.messages.error;
      setPasskeyMsg(`${t.login.passkeyError}: ${message}`);
    } finally {
      setCreateBusy(false);
    }
  };

  const openCreateFlow = () => {
    setPasskeyMsg(null);
    setCreateFlowOpen(true);
  };

  const closeCreateFlow = () => {
    setCreateFlowOpen(false);
    setScannerOpen(false);
    setScanMsg(null);
    setPasskeyMsg(null);
  };

  const apyLabel = `${((apyAnnual ?? DEFAULT_LOGIN_APY_ANNUAL) * 100).toFixed(2)}%`;

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <span className="auth-logo" style={{ marginBottom: 0 }}>{t.appName}</span>
          <LanguageToggle lang={lang} setLang={setLang} />
        </div>
        <p className="auth-cta">
          {t.login.investNowPrefix} <strong>{apyLabel} APY</strong>
        </p>

        <div className="auth-section" style={{ marginBottom: 12 }}>
          <button
            className="btn btn-primary btn-full"
            type="button"
            onClick={onPasskeySignIn}
            disabled={signInBusy}
          >
            {signInBusy ? t.login.passkeySigningIn : t.login.passkeySignIn}
          </button>
        </div>

        {!createFlowOpen ? (
          <div className="auth-section">
            <button
              className="btn btn-secondary btn-full"
              type="button"
              onClick={openCreateFlow}
            >
              {t.login.passkeyCreate}
            </button>
          </div>
        ) : (
          <div className="auth-section">
            <p className="field-label" style={{ marginBottom: 6 }}>{t.login.invitationCode}</p>
            <div className="scanner-input-row">
              <input
                className="input"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                placeholder={t.login.invitationPlaceholder}
                aria-label={t.login.invitationCode}
                required
              />
              <button
                className="btn btn-secondary btn-sm scanner-input-row__btn"
                type="button"
                onClick={() => setScannerOpen((prev) => !prev)}
              >
                {scannerOpen ? t.login.scanStop : t.login.scan}
              </button>
            </div>
            {scanMsg ? (
              <p className="muted text-xs" style={{ marginTop: 6 }}>
                {scanMsg}
              </p>
            ) : null}
            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              <button
                className="btn btn-secondary"
                type="button"
                onClick={closeCreateFlow}
                disabled={createBusy}
                style={{ flex: 1 }}
              >
                {t.login.back}
              </button>
              <button
                className="btn btn-primary"
                type="button"
                onClick={onCreate}
                disabled={createBusy}
                style={{ flex: 1 }}
              >
                {createBusy ? t.login.passkeyCreating : t.login.passkeyCreate}
              </button>
            </div>
          </div>
        )}

        {passkeyMsg && (
          <p className="muted text-xs" style={{ marginTop: 10 }}>
            {passkeyMsg}
          </p>
        )}

        <div style={{ height: 16 }} />
        <p className="muted text-sm" style={{ textAlign: "center" }}>
          <a href="/admin/login" style={{ color: "var(--color-primary)", textDecoration: "underline" }}>
            {t.login.adminLogin}
          </a>
        </p>
      </div>

      {scannerOpen && (
        <div className="scanner-modal">
          <div className="scanner-modal__card">
            <p className="field-label">{t.login.scanStart}</p>
            <video ref={videoRef} className="scanner-modal__video" autoPlay playsInline muted />
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                void onUploadScan(file);
              }}
            />
            <p className="muted text-xs" style={{ marginTop: 8 }}>
              {scanMsg ?? t.login.scanNoCode}
            </p>
            <div style={{ display: "flex", gap: 8, marginTop: 8, justifyContent: "center", flexWrap: "wrap" }}>
              <button
                className="btn btn-secondary btn-sm"
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={scanUploadBusy}
              >
                {scanUploadBusy ? t.login.scanUploading : t.login.scanUpload}
              </button>
              <button
                className="btn btn-secondary btn-sm"
                type="button"
                onClick={() => setScannerOpen(false)}
              >
                {t.login.scanStop}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
