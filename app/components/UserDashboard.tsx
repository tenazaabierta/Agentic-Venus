"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import QRCode from "qrcode";
import { LanguageToggle } from "./LanguageToggle";
import { useLanguage } from "./useLanguage";
import {
  authenticatePasskeyForAction,
  recoverSeedToDevice,
  registerPasskeyForCurrentUser,
  resolveLocalSeedForCredential,
} from "@/lib/passkeyClient";
import { buildSignedLybiWithdrawTx, type WithdrawContextPayload } from "@/lib/withdrawClient";
import { isCardanoAddress } from "@/lib/cardanoAddress";
import {
  disableWebPushForCurrentDevice,
  enableWebPushForCurrentDevice,
  getWebPushClientStatus,
} from "@/lib/webPushClient";

type Tab = "home" | "position" | "settings";

type PushClientState = {
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  configured: boolean;
  enabledSubscriptions: number;
  totalSubscriptions: number;
  deviceSubscribed: boolean;
};

type PasskeySummary = {
  id: number;
  credentialShort: string;
  deviceType: string | null;
  backedUp: boolean | null;
  transports: string[];
  createdAt: string | null;
  lastUsedAt: string | null;
};

type MeResponse = {
  user: {
    id: number;
    phone: string;
    name: string | null;
    username: string | null;
    preferred_lang: string;
  };
  wallet: string | null;
  lybi: string;
  adaLovelace: string;
  ada: number;
  valueUsd: number | null;
  bonusUsd: number;
  totalUsd: number;
  apr: number | null;
  growthDailyRate: number | null;
  notificationsUnread?: number;
  notifications?: Array<{
    id: number;
    kind: string;
    title: string;
    body: string | null;
    readAt: string | null;
    createdAt: string | null;
    payload: {
      activityId: number | null;
      activityType: string | null;
      amountUsd: number | null;
      amountLybi: number | null;
      txHash: string | null;
      activityDate: string | null;
    } | null;
  }>;
  activity: Array<{
    id: number;
    type: string;
    amountUsd: number;
    amountLybi: number | null;
    txHash: string | null;
    note: string | null;
    date: string | null;
    createdAt: string | null;
  }>;
};

type CompositionResponse = {
  source: string;
  slices: Array<{ symbol: string; label: string; percent: number; aprAnnual: number | null }>;
  status?: "trusted" | "fallback_latest" | "fallback_static";
  reasonCode?: string | null;
  lastTrustedAsOf?: string | null;
};

type ReferralResponse = {
  referralCode: string;
  registerUrl: string;
  bonusUsd: number;
  referralFeeAnnualUsd: number;
  tree?: Array<{
    id: number;
    name: string | null;
    username: string | null;
    createdAt: string | null;
    walletAddress: string | null;
    depositedLybi: number;
    depositedUsd: number;
    referralFeeAnnualUsd: number;
    alias: string | null;
    isAmbassador: boolean;
    children: Array<{
      id: number;
      name: string | null;
      username: string | null;
      createdAt: string | null;
      walletAddress: string | null;
      depositedLybi: number;
      depositedUsd: number;
      referralFeeAnnualUsd: number;
      alias: string | null;
      isAmbassador: boolean;
    }>;
  }>;
};

type PriceResponse = {
  navAda: number | null;
  navUsd: number | null;
  adaUsd: number | null;
  source: string;
  apr?: number | null;
};

const TRUSTED_COMP_SOURCE = "Liqwid v2 (exchangeRate * oracle price) + Blockfrost holdings";
const FETCH_TIMEOUT_MS = 12_000;
const DISPLAY_TICK_MS = 250;
const DASHBOARD_POLL_MS = 1_800_000;
const RETRY_BACKOFF_MS = 30_000;
const ME_TTL_MS = 1_800_000;
const COMPOSITION_TTL_MS = 6 * 60 * 60 * 1000;
const REFERRAL_TTL_MS = 6 * 60 * 60 * 1000;
const PRICE_TTL_MS = 30 * 60 * 1000;
const PASSKEY_TTL_MS = 6 * 60 * 60 * 1000;
const VISIBILITY_REFRESH_MIN_GAP_MS = 5 * 60 * 1000;
const LEGACY_FALLBACK_COOLDOWN_MS = 30 * 60 * 1000;
const PRICE_NULL_FALLBACK_COOLDOWN_MS = 2 * 60 * 1000;
const WITHDRAW_BALANCE_POLL_DELAYS_MS = [0, 3000, 8000, 15000, 30000];
const PULL_REFRESH_TOUCH_THRESHOLD_PX = 80;
const PULL_REFRESH_WHEEL_THRESHOLD = 120;
const PULL_REFRESH_COOLDOWN_MS = 3000;
const ENABLE_LEGACY_FALLBACK = process.env.NEXT_PUBLIC_ENABLE_LEGACY_FALLBACK === "1";
const LYBI_DECIMALS = 6;
const ADA_MIN_RECOMMENDED = 2;
type DashboardResponse = {
  me: MeResponse | null;
  composition: CompositionResponse | null;
  referral: ReferralResponse | null;
  price: PriceResponse | null;
};

function formatValueParts(value: number): { intPart: string; decimals: string } {
  const fixed = Number.isFinite(value) ? value.toFixed(6) : "0.000000";
  const [intPartRaw, decimalsRaw] = fixed.split(".");
  const intPart = Number(intPartRaw).toLocaleString("en-US");
  return { intPart, decimals: decimalsRaw ?? "000000" };
}

function formatActivityDate(value: string | null, locale: string): string {
  if (!value) return "—";
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString(locale, { month: "short", day: "2-digit", year: "numeric", timeZone: "UTC" });
}

function formatSnapshotDateTime(value: string | null | undefined, locale: string): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString(locale, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
}

function referralDisplayName(node: {
  id: number;
  name: string | null;
  username: string | null;
  alias?: string | null;
}): string {
  if (node.alias && node.alias.trim().length > 0) return node.alias.trim();
  if (node.name && node.name.trim().length > 0) return node.name.trim();
  if (node.username && node.username.trim().length > 0) return node.username.trim();
  return `User #${node.id}`;
}

function iconPencil(): string {
  return "\u270E";
}

function lybiRawToFloat(raw: string | null | undefined): number {
  const n = Number(raw ?? "0");
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n / Math.pow(10, LYBI_DECIMALS);
}

function toBigIntOrZero(value: string | null | undefined): bigint {
  try {
    return BigInt(String(value ?? "0"));
  } catch {
    return 0n;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return "$0.00";
  return `$${value.toFixed(2)}`;
}

function formatLybi(value: number): string {
  if (!Number.isFinite(value)) return "0.000000";
  return value.toFixed(6);
}

export function UserDashboard() {
  const { lang, setLang, t } = useLanguage();
  const [tab, setTab] = useState<Tab>("home");
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [comp, setComp] = useState<CompositionResponse | null>(null);
  const [compMeta, setCompMeta] = useState<{
    source: string;
    reasonCode: string | null;
    lastTrustedAsOf: string | null;
  } | null>(null);
  const [referral, setReferral] = useState<ReferralResponse | null>(null);
  const [price, setPrice] = useState<PriceResponse | null>(null);
  const [passkeyCount, setPasskeyCount] = useState<number | null>(null);
  const [passkeyItems, setPasskeyItems] = useState<PasskeySummary[]>([]);
  const [showPasskeyList, setShowPasskeyList] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [pushState, setPushState] = useState<PushClientState | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [notificationsBusy, setNotificationsBusy] = useState(false);
  const [homeRefreshBusy, setHomeRefreshBusy] = useState(false);
  const [pullProgress, setPullProgress] = useState(0);
  const [pullActive, setPullActive] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [withdrawUsdAmount, setWithdrawUsdAmount] = useState("");
  const [withdrawAddress, setWithdrawAddress] = useState("");
  const [withdrawBusy, setWithdrawBusy] = useState(false);
  const [withdrawStatusTone, setWithdrawStatusTone] = useState<"idle" | "running" | "ok" | "error">("idle");
  const [withdrawStatusLines, setWithdrawStatusLines] = useState<string[]>([]);
  const [nameDraft, setNameDraft] = useState("");
  const [nameEditing, setNameEditing] = useState(true);
  const [seedPhrase, setSeedPhrase] = useState<string | null>(null);
  const [seedRevealBusy, setSeedRevealBusy] = useState(false);
  const [displayTotal, setDisplayTotal] = useState(0);
  const [depositToastVisible, setDepositToastVisible] = useState(false);
  const [showReferralQr, setShowReferralQr] = useState(false);
  const [referralQrDataUrl, setReferralQrDataUrl] = useState("");
  const [referralAliasDraft, setReferralAliasDraft] = useState<Record<number, string>>({});
  const [referralAliasSaving, setReferralAliasSaving] = useState<Record<number, boolean>>({});
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const dailyGrowthRef = useRef<number>(0);
  const baseValueRef = useRef(0);
  const baseTimeRef = useRef(Date.now());
  const displayRef = useRef(0);
  const trustedCompositionRef = useRef<CompositionResponse | null>(null);
  const loadInFlightRef = useRef(false);
  const meFetchedAtRef = useRef(0);
  const compFetchedAtRef = useRef(0);
  const referralFetchedAtRef = useRef(0);
  const priceFetchedAtRef = useRef(0);
  const passkeysFetchedAtRef = useRef(0);
  const lastVisibilityRefreshAtRef = useRef(0);
  const legacyFallbackNextAllowedAtRef = useRef(0);
  const priceNullFallbackNextAllowedAtRef = useRef(0);
  const pullTouchStartYRef = useRef<number | null>(null);
  const pullTriggeredRef = useRef(false);
  const pullWheelAccumRef = useRef(0);
  const pullWheelResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPullRefreshAtRef = useRef(0);
  const homeRefreshInFlightRef = useRef(false);
  const depositToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchPrivateWithTimeout = useCallback(async (url: string, init?: RequestInit) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      return await fetch(url, {
        ...init,
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }, []);

  const fetchPrivateJson = useCallback(async <T,>(url: string): Promise<T | null> => {
    try {
      const res = await fetchPrivateWithTimeout(url);
      if (res.status === 401 || res.status === 403) {
        if (typeof window !== "undefined") window.location.href = "/login";
        return null;
      }
      if (!res.ok) return null;
      return await res.json() as T;
    } catch {
      return null;
    }
  }, [fetchPrivateWithTimeout]);

  const hydrateReferralAliasDrafts = useCallback((payload: ReferralResponse) => {
    const items: Array<{ id: number; alias: string | null }> = [];
    for (const node of payload.tree ?? []) {
      items.push({ id: node.id, alias: node.alias });
      for (const child of node.children ?? []) {
        items.push({ id: child.id, alias: child.alias });
      }
    }
    setReferralAliasDraft((prev) => {
      const next: Record<number, string> = {};
      for (const item of items) {
        const normalizedAlias = String(item.alias ?? "").trim();
        next[item.id] = Object.prototype.hasOwnProperty.call(prev, item.id)
          ? prev[item.id]
          : normalizedAlias;
      }
      return next;
    });
  }, []);

  const applyDashboardSnapshot = useCallback((dashboardJson: DashboardResponse, now = Date.now()) => {
    if (dashboardJson.me) {
      meFetchedAtRef.current = now;
      setMe(dashboardJson.me);
      dailyGrowthRef.current = Math.max(dashboardJson.me.growthDailyRate ?? 0, 0);
      const incomingBase = dashboardJson.me.totalUsd ?? 0;
      const monotonicBase = Math.max(displayRef.current, incomingBase);
      baseValueRef.current = monotonicBase;
      baseTimeRef.current = Date.now();
      displayRef.current = monotonicBase;
      setDisplayTotal(monotonicBase);
    }
    if (dashboardJson.composition) {
      compFetchedAtRef.current = now;
      setComp(dashboardJson.composition);
      if (dashboardJson.composition.status === "trusted") {
        trustedCompositionRef.current = dashboardJson.composition;
      }
      const compositionSource = String(dashboardJson.composition.source ?? "").trim();
      setCompMeta({
        source: compositionSource || TRUSTED_COMP_SOURCE,
        reasonCode: dashboardJson.composition.reasonCode ?? null,
        lastTrustedAsOf: dashboardJson.composition.lastTrustedAsOf ?? null,
      });
    }
    if (dashboardJson.referral) {
      referralFetchedAtRef.current = now;
      setReferral(dashboardJson.referral);
      hydrateReferralAliasDrafts(dashboardJson.referral);
    }
    if (dashboardJson.price) {
      priceFetchedAtRef.current = now;
      setPrice(dashboardJson.price);
    }
  }, [hydrateReferralAliasDrafts]);

  const requestForcedDashboardRefresh = useCallback(async (opts?: {
    includeComposition?: boolean;
    includeReferral?: boolean;
    includePrice?: boolean;
  }): Promise<DashboardResponse | null> => {
    const includeKeys: string[] = ["me"];
    if (opts?.includeComposition) includeKeys.push("composition");
    if (opts?.includeReferral) includeKeys.push("referral");
    if (opts?.includePrice) includeKeys.push("price");
    const query = `?include=${encodeURIComponent(includeKeys.join(","))}&refresh=1`;
    try {
      const res = await fetchPrivateWithTimeout(`/api/dashboard${query}`, {
        cache: "no-store",
        credentials: "include",
      });
      if (res.status === 401 || res.status === 403) {
        if (typeof window !== "undefined") window.location.href = "/login";
        return null;
      }
      if (!res.ok) return null;
      const dashboardJson = await res.json() as DashboardResponse;
      applyDashboardSnapshot(dashboardJson, Date.now());
      return dashboardJson;
    } catch {
      return null;
    }
  }, [applyDashboardSnapshot, fetchPrivateWithTimeout]);

  const appendWithdrawStatus = useCallback((text: string) => {
    const ts = new Date().toLocaleTimeString(lang === "es" ? "es-AR" : "en-US", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    setWithdrawStatusLines((prev) => [...prev, `[${ts}] ${text}`]);
  }, [lang]);

  const loadPasskeyCount = useCallback(async (force?: boolean) => {
    const now = Date.now();
    if (!force && passkeysFetchedAtRef.current !== 0 && now - passkeysFetchedAtRef.current <= PASSKEY_TTL_MS) {
      return;
    }
    const payload = await fetchPrivateJson<{ count?: number; items?: PasskeySummary[] }>("/api/me/passkeys");
    if (payload && Number.isFinite(Number(payload.count ?? NaN))) {
      passkeysFetchedAtRef.current = now;
      setPasskeyCount(Number(payload.count ?? 0));
      setPasskeyItems(Array.isArray(payload.items) ? payload.items : []);
      return;
    }
    passkeysFetchedAtRef.current = now - PASSKEY_TTL_MS + RETRY_BACKOFF_MS;
  }, [fetchPrivateJson]);

  const loadPushStatus = useCallback(async () => {
    const status = await getWebPushClientStatus().catch(() => ({
      supported: false,
      permission: "unsupported" as const,
      configured: false,
      enabledSubscriptions: 0,
      totalSubscriptions: 0,
      deviceSubscribed: false,
    }));
    setPushState(status);
  }, []);

  const load = useCallback(async (opts?: {
    includeComposition?: boolean;
    includeReferral?: boolean;
    includePrice?: boolean;
  }) => {
    if (loadInFlightRef.current) return;
    loadInFlightRef.current = true;
    try {
      const includeComposition = Boolean(opts?.includeComposition);
      const includeReferral = Boolean(opts?.includeReferral);
      const includePrice = Boolean(opts?.includePrice);
      const now = Date.now();
      const needMe = meFetchedAtRef.current === 0 || now - meFetchedAtRef.current > ME_TTL_MS;
      const needComposition = includeComposition && (
        compFetchedAtRef.current === 0 || now - compFetchedAtRef.current > COMPOSITION_TTL_MS
      );
      const needReferral = includeReferral && (
        referralFetchedAtRef.current === 0 || now - referralFetchedAtRef.current > REFERRAL_TTL_MS
      );
      const needPrice = includePrice && (
        priceFetchedAtRef.current === 0 || now - priceFetchedAtRef.current > PRICE_TTL_MS
      );

      if (!needMe && !needComposition && !needReferral && !needPrice) return;

      const includeKeys: string[] = [];
      if (needMe) includeKeys.push("me");
      if (needComposition) includeKeys.push("composition");
      if (needReferral) includeKeys.push("referral");
      if (needPrice) includeKeys.push("price");
      const query = includeKeys.length ? `?include=${encodeURIComponent(includeKeys.join(","))}` : "";
      let meJson: MeResponse | null = null;
      let compJson: CompositionResponse | null = null;
      let refJson: ReferralResponse | null = null;
      let priceJson: PriceResponse | null = null;

      const dashboardRes = await fetchPrivateWithTimeout(`/api/dashboard${query}`).catch(() => null);
      if (dashboardRes?.ok) {
        const dashboardJson = await dashboardRes.json() as DashboardResponse;
        meJson = dashboardJson.me;
        compJson = dashboardJson.composition;
        refJson = dashboardJson.referral;
        priceJson = dashboardJson.price;
      } else {
        if (dashboardRes && (dashboardRes.status === 401 || dashboardRes.status === 403)) {
          if (typeof window !== "undefined") window.location.href = "/login";
          return;
        }
        const canUseLegacyFallback = now >= legacyFallbackNextAllowedAtRef.current;
        if (ENABLE_LEGACY_FALLBACK && canUseLegacyFallback) {
          legacyFallbackNextAllowedAtRef.current = now + LEGACY_FALLBACK_COOLDOWN_MS;
          // Keep compatibility fallback, but heavily rate-limit legacy endpoints
          // to avoid request storms when /api/dashboard is temporarily unhealthy.
          const [meFallback, compFallback, refFallback, priceFallback] = await Promise.all([
            needMe ? fetchPrivateJson<MeResponse>("/api/me") : Promise.resolve<MeResponse | null>(null),
            needComposition
              ? fetchPrivateJson<CompositionResponse>("/api/lybi-composition")
              : Promise.resolve<CompositionResponse | null>(null),
            needReferral ? fetchPrivateJson<ReferralResponse>("/api/me/referral") : Promise.resolve<ReferralResponse | null>(null),
            needPrice ? fetchPrivateJson<PriceResponse>("/api/lybi-price") : Promise.resolve<PriceResponse | null>(null),
          ]);
          meJson = meFallback;
          compJson = compFallback;
          refJson = refFallback;
          priceJson = priceFallback;
        }
      }

      if (needMe && meJson) {
        meFetchedAtRef.current = now;
        setMe(meJson);
        dailyGrowthRef.current = Math.max(meJson.growthDailyRate ?? 0, 0);
        const incomingBase = meJson.totalUsd ?? 0;
        const monotonicBase = Math.max(displayRef.current, incomingBase);
        baseValueRef.current = monotonicBase;
        baseTimeRef.current = Date.now();
        displayRef.current = monotonicBase;
        setDisplayTotal(monotonicBase);
        const pref = meJson.user?.preferred_lang;
        if ((pref === "en" || pref === "es") && pref !== lang) setLang(pref);
      } else if (needMe) {
        meFetchedAtRef.current = now - ME_TTL_MS + RETRY_BACKOFF_MS;
      }

      if (needComposition) {
        compFetchedAtRef.current = compJson ? now : now - COMPOSITION_TTL_MS + RETRY_BACKOFF_MS;
        setCompMeta(compJson ? {
          source: compJson.source,
          reasonCode: compJson.reasonCode ?? null,
          lastTrustedAsOf: compJson.lastTrustedAsOf ?? null,
        } : null);
        if (compJson?.source === TRUSTED_COMP_SOURCE && compJson.slices?.length) {
          trustedCompositionRef.current = compJson;
          setComp(compJson);
        } else if (trustedCompositionRef.current) {
          setComp(trustedCompositionRef.current);
        } else {
          setComp(null);
        }
      }
      if (needReferral) {
        referralFetchedAtRef.current = refJson ? now : now - REFERRAL_TTL_MS + RETRY_BACKOFF_MS;
        if (refJson) {
          setReferral(refJson);
          hydrateReferralAliasDrafts(refJson);
        }
      }
      if (needPrice) {
        if (!priceJson && now >= priceNullFallbackNextAllowedAtRef.current) {
          priceNullFallbackNextAllowedAtRef.current = now + PRICE_NULL_FALLBACK_COOLDOWN_MS;
          const priceFallback = await fetchPrivateJson<PriceResponse>("/api/lybi-price");
          if (priceFallback) {
            priceJson = priceFallback;
          }
        }
        priceFetchedAtRef.current = priceJson ? now : now - PRICE_TTL_MS + RETRY_BACKOFF_MS;
        if (priceJson) {
          setPrice(priceJson);
          if (priceJson.apr !== undefined && priceJson.apr !== null && Number.isFinite(priceJson.apr)) {
            dailyGrowthRef.current = Math.max(priceJson.apr / 365, 0);
          }
        }
      }
    } catch {
      // Keep stale UI data when a request hangs or times out.
    } finally {
      loadInFlightRef.current = false;
      setLoading(false);
    }
  }, [fetchPrivateJson, fetchPrivateWithTimeout, hydrateReferralAliasDrafts, lang, setLang]);

  useEffect(() => {
    const includeComposition = tab === "position";
    const includeSettings = tab === "settings";
    const includeHome = tab === "home";
    if (includeSettings) {
      referralFetchedAtRef.current = 0;
    }
    void load({
      includeComposition,
      includeReferral: includeSettings,
      includePrice: includeSettings || includeHome,
    });
    if (includeSettings) {
      void loadPasskeyCount();
      void loadPushStatus();
    }
    const runVisibleLoad = () => {
      if (document.hidden) return;
      const now = Date.now();
      if (now - lastVisibilityRefreshAtRef.current < VISIBILITY_REFRESH_MIN_GAP_MS) return;
      lastVisibilityRefreshAtRef.current = now;
      void load({
        includeComposition,
        includeReferral: includeSettings,
        includePrice: includeSettings || includeHome,
      });
      if (includeSettings) {
        void loadPasskeyCount();
        void loadPushStatus();
      }
    };
    const poll = setInterval(
      runVisibleLoad,
      DASHBOARD_POLL_MS,
    );
    document.addEventListener("visibilitychange", runVisibleLoad);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", runVisibleLoad);
    };
  }, [load, loadPasskeyCount, loadPushStatus, tab]);

  useEffect(() => {
    if (tab !== "settings") return;
    const currentName = String(me?.user?.name ?? "").trim();
    setNameDraft(currentName);
    setNameEditing(currentName.length === 0);
  }, [me?.user?.id, me?.user?.name, tab]);

  useEffect(() => {
    const timer = setInterval(() => {
      const dailyRate = dailyGrowthRef.current;
      const base = baseValueRef.current;
      if (!dailyRate || !Number.isFinite(dailyRate) || base <= 0) {
        displayRef.current = base;
        setDisplayTotal(base);
        return;
      }
      const msPerDay = 24 * 60 * 60 * 1000;
      const elapsed = Date.now() - baseTimeRef.current;
      const next = base * Math.pow(1 + dailyRate, elapsed / msPerDay);
      displayRef.current = next;
      setDisplayTotal(next);
    }, DISPLAY_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    return () => {
      if (depositToastTimerRef.current) {
        clearTimeout(depositToastTimerRef.current);
        depositToastTimerRef.current = null;
      }
    };
  }, []);

  const parts = useMemo(() => formatValueParts(displayTotal), [displayTotal]);
  const availableLybi = useMemo(() => lybiRawToFloat(me?.lybi), [me?.lybi]);
  const availableAda = useMemo(() => {
    const ada = Number(me?.ada ?? 0);
    return Number.isFinite(ada) && ada > 0 ? ada : 0;
  }, [me?.ada]);
  const hasRecommendedAda = availableAda >= ADA_MIN_RECOMMENDED;
  const lybiUsdPrice = useMemo(() => {
    if (typeof price?.navUsd === "number" && Number.isFinite(price.navUsd) && price.navUsd > 0) return price.navUsd;
    const meValue = Number(me?.valueUsd ?? NaN);
    if (Number.isFinite(meValue) && meValue > 0 && availableLybi > 0) return meValue / availableLybi;
    return null;
  }, [availableLybi, me?.valueUsd, price?.navUsd]);
  const maxWithdrawUsd = useMemo(() => {
    if (!lybiUsdPrice || lybiUsdPrice <= 0) return 0;
    return availableLybi * lybiUsdPrice;
  }, [availableLybi, lybiUsdPrice]);
  const withdrawLybiEstimate = useMemo(() => {
    const usd = Number(withdrawUsdAmount.trim());
    if (!Number.isFinite(usd) || usd <= 0 || !lybiUsdPrice || lybiUsdPrice <= 0) return null;
    const lybi = usd / lybiUsdPrice;
    if (!Number.isFinite(lybi) || lybi <= 0) return null;
    return lybi;
  }, [withdrawUsdAmount, lybiUsdPrice]);
  const notificationsUnread = Math.max(0, Number(me?.notificationsUnread ?? 0));
  const notificationRows = me?.notifications ?? [];
  const activityRows = me?.activity ?? [];
  const pullProgressClamped = Math.max(0, Math.min(1, pullProgress));
  const annualApr = useMemo(() => {
    const meApr = me?.apr;
    if (typeof meApr === "number" && Number.isFinite(meApr) && meApr > 0) return meApr;
    const priceApr = price?.apr;
    if (typeof priceApr === "number" && Number.isFinite(priceApr) && priceApr > 0) return priceApr;
    return null;
  }, [me?.apr, price?.apr]);

  const pieBackground = useMemo(() => {
    const slices = comp?.slices ?? [];
    if (!slices.length) return "conic-gradient(#CBD5E1 0 100%)";
    const colors = ["#FF385C", "#1565C0", "#1B7A3E", "#F57F17", "#6D28D9", "#0E7490"];
    let acc = 0;
    const stops = slices.map((slice, i) => {
      const start = acc;
      acc += Math.max(0, slice.percent);
      return `${colors[i % colors.length]} ${start}% ${acc}%`;
    });
    return `conic-gradient(${stops.join(", ")})`;
  }, [comp]);

  const saveProfile = async () => {
    const normalizedName = nameDraft.trim();
    const res = await fetch("/api/me/profile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: normalizedName,
        preferredLang: lang,
      }),
    });
    if (res.ok) {
      setMsg(t.messages.saved);
      setNameEditing(false);
      await load();
      return;
    }
    setMsg(t.messages.error);
  };

  const onCopyReferral = async () => {
    if (!referralCodeValue) return;
    await navigator.clipboard.writeText(referralCodeValue);
    setMsg(t.messages.copied);
  };

  const onCopyDepositAddress = async () => {
    if (!me?.wallet) return;
    await navigator.clipboard.writeText(me.wallet);
    setMsg(t.messages.walletCopied);
    setDepositToastVisible(true);
    if (depositToastTimerRef.current) clearTimeout(depositToastTimerRef.current);
    depositToastTimerRef.current = setTimeout(() => {
      setDepositToastVisible(false);
      depositToastTimerRef.current = null;
    }, 2000);
  };

  const onMarkAllNotificationsRead = useCallback(async () => {
    if (notificationsBusy) return;
    if (notificationsUnread <= 0) return;
    setNotificationsBusy(true);
    try {
      const res = await fetchPrivateWithTimeout("/api/me/notifications/read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ all: true }),
        credentials: "include",
      });
      if (!res.ok) return;
      const payload = await res.json().catch(() => null) as { unread?: number } | null;
      const nextUnread = Math.max(0, Number(payload?.unread ?? 0));
      setMe((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          notificationsUnread: nextUnread,
          notifications: (prev.notifications ?? []).map((item) => (
            item.readAt ? item : { ...item, readAt: new Date().toISOString() }
          )),
        };
      });
    } catch {
      // keep current state
    } finally {
      setNotificationsBusy(false);
    }
  }, [fetchPrivateWithTimeout, notificationsBusy, notificationsUnread]);

  const applyReferralAliasLocal = useCallback((referredUserId: number, alias: string | null) => {
    setReferral((prev) => {
      if (!prev?.tree?.length) return prev;
      return {
        ...prev,
        tree: prev.tree.map((node) => {
          if (node.id === referredUserId) {
            return { ...node, alias };
          }
          if (!node.children?.length) return node;
          return {
            ...node,
            children: node.children.map((child) => (
              child.id === referredUserId
                ? { ...child, alias }
                : child
            )),
          };
        }),
      };
    });
  }, []);

  const onSaveReferralAlias = useCallback(async (referredUserId: number) => {
    if (!Number.isFinite(referredUserId) || referredUserId <= 0) return;
    const alias = String(referralAliasDraft[referredUserId] ?? "").trim();
    setReferralAliasSaving((prev) => ({ ...prev, [referredUserId]: true }));
    try {
      const res = await fetch("/api/me/referral/alias", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ referredUserId, alias }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null) as { error?: string } | null;
        setMsg(`${t.messages.error}: ${String(payload?.error ?? `http_${res.status}`)}`);
        return;
      }
      const payload = await res.json().catch(() => ({ alias: alias || null })) as { alias?: string | null };
      const normalizedAlias = String(payload.alias ?? "").trim() || null;
      applyReferralAliasLocal(referredUserId, normalizedAlias);
      setReferralAliasDraft((prev) => ({ ...prev, [referredUserId]: normalizedAlias ?? "" }));
      setMsg(t.settings.referralAliasSaved);
    } catch {
      setMsg(t.messages.error);
    } finally {
      setReferralAliasSaving((prev) => ({ ...prev, [referredUserId]: false }));
    }
  }, [applyReferralAliasLocal, referralAliasDraft, t.messages.error, t.settings.referralAliasSaved]);

  const onRegisterPasskey = async () => {
    setPasskeyBusy(true);
    try {
      const result = await registerPasskeyForCurrentUser();
      if (!result.ok) {
        setMsg(`${t.settings.passkeyError}: ${result.error}`);
        return;
      }
      passkeysFetchedAtRef.current = Date.now();
      setPasskeyCount(result.count);
      setMsg(t.messages.passkeyEnabled);
    } catch (err) {
      const message = err instanceof Error ? err.message : t.messages.error;
      setMsg(`${t.settings.passkeyError}: ${message}`);
    } finally {
      setPasskeyBusy(false);
    }
  };

  const onEnablePush = useCallback(async () => {
    if (pushBusy) return;
    if (pushState && !pushState.supported) {
      setMsg(t.settings.pushUnsupported);
      return;
    }
    if (pushState && !pushState.configured) {
      setMsg(t.settings.pushNotConfigured);
      return;
    }
    setPushBusy(true);
    try {
      const status = await enableWebPushForCurrentDevice();
      setPushState(status);
      if (!status.supported) {
        setMsg(t.settings.pushUnsupported);
      } else if (!status.configured) {
        setMsg(t.settings.pushNotConfigured);
      } else if (status.permission !== "granted") {
        setMsg(t.settings.pushPermissionDenied);
      } else {
        setMsg(t.messages.pushEnabled);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : t.messages.error;
      setMsg(`${t.settings.pushError}: ${message}`);
    } finally {
      setPushBusy(false);
    }
  }, [pushBusy, pushState, t.settings.pushUnsupported, t.settings.pushNotConfigured, t.settings.pushPermissionDenied, t.settings.pushError, t.messages.pushEnabled, t.messages.error]);

  const onDisablePush = useCallback(async () => {
    if (pushBusy) return;
    setPushBusy(true);
    try {
      const status = await disableWebPushForCurrentDevice();
      setPushState(status);
      setMsg(t.messages.pushDisabled);
    } catch (err) {
      const message = err instanceof Error ? err.message : t.messages.error;
      setMsg(`${t.settings.pushError}: ${message}`);
    } finally {
      setPushBusy(false);
    }
  }, [pushBusy, t.messages.pushDisabled, t.settings.pushError, t.messages.error]);

  const onRevealSeedPhrase = useCallback(async () => {
    setSeedRevealBusy(true);
    setMsg(null);
    try {
      const passkeyIdentifier = String(me?.user?.username ?? me?.user?.phone ?? "").trim();
      if (!passkeyIdentifier) {
        setMsg(`${t.login.passkeyError}: passkey_identifier_required`);
        return;
      }
      const authResult = await authenticatePasskeyForAction(passkeyIdentifier);
      if (!authResult.ok) {
        setMsg(`${t.login.passkeyError}: ${authResult.error}`);
        return;
      }

      let seedRecord = await resolveLocalSeedForCredential({
        credentialId: authResult.credentialId,
        walletAddress: me?.wallet,
      });
      if (!seedRecord) {
        seedRecord = await recoverSeedToDevice(authResult.credentialId);
      }

      if (!seedRecord?.mnemonic) {
        setSeedPhrase(null);
        setMsg(t.settings.seedRecoverNeeded);
        return;
      }

      setSeedPhrase(seedRecord.mnemonic.trim());
      setMsg(t.settings.seedRevealReady);
    } catch (err) {
      const message = err instanceof Error ? err.message : t.messages.error;
      setMsg(`${t.settings.seedRevealError}: ${message}`);
    } finally {
      setSeedRevealBusy(false);
    }
  }, [
    me?.wallet,
    me?.user?.phone,
    me?.user?.username,
    t.login.passkeyError,
    t.messages.error,
    t.settings.seedRevealError,
    t.settings.seedRecoverNeeded,
    t.settings.seedRevealReady,
  ]);

  const onDeleteAccount = useCallback(async () => {
    if (deleteBusy) return;
    const confirmed = typeof window !== "undefined"
      ? window.confirm(t.settings.deleteAccountBackupConfirm)
      : false;
    if (!confirmed) return;

    setDeleteBusy(true);
    setMsg(t.settings.deleteAccountPasskeyStep);
    try {
      const passkeyIdentifier = String(me?.user?.username ?? me?.user?.phone ?? "").trim();
      if (!passkeyIdentifier) {
        setMsg(`${t.login.passkeyError}: passkey_identifier_required`);
        return;
      }
      const authResult = await authenticatePasskeyForAction(passkeyIdentifier);
      if (!authResult.ok) {
        setMsg(`${t.login.passkeyError}: ${authResult.error}`);
        return;
      }

      const res = await fetch("/api/me/account/delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ credentialId: authResult.credentialId }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null) as { error?: string } | null;
        setMsg(`${t.messages.error}: ${String(payload?.error ?? `http_${res.status}`)}`);
        return;
      }

      setMsg(t.messages.accountDeleted);
      if (typeof window !== "undefined") {
        window.location.href = "/login";
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : t.messages.error;
      setMsg(`${t.messages.error}: ${message}`);
    } finally {
      setDeleteBusy(false);
    }
  }, [
    deleteBusy,
    me?.user?.phone,
    me?.user?.username,
    t.login.passkeyError,
    t.messages.accountDeleted,
    t.messages.error,
    t.settings.deleteAccountBackupConfirm,
    t.settings.deleteAccountPasskeyStep,
  ]);

  const refreshHomeByGesture = useCallback(async () => {
    if (homeRefreshInFlightRef.current) return;
    homeRefreshInFlightRef.current = true;
    setHomeRefreshBusy(true);
    try {
      const snapshot = await requestForcedDashboardRefresh({
        includeReferral: true,
        includePrice: true,
      });
      setMsg(snapshot ? t.messages.balanceRefreshOk : t.messages.balanceRefreshError);
    } finally {
      setHomeRefreshBusy(false);
      homeRefreshInFlightRef.current = false;
      setPullActive(false);
      setPullProgress(0);
    }
  }, [requestForcedDashboardRefresh, t.messages.balanceRefreshError, t.messages.balanceRefreshOk]);

  useEffect(() => {
    if (tab !== "home") return;

    const clearWheelResetTimer = () => {
      if (pullWheelResetTimerRef.current) {
        clearTimeout(pullWheelResetTimerRef.current);
        pullWheelResetTimerRef.current = null;
      }
    };
    const scheduleWheelReset = () => {
      clearWheelResetTimer();
      pullWheelResetTimerRef.current = setTimeout(() => {
        pullWheelAccumRef.current = 0;
        if (!homeRefreshInFlightRef.current) {
          setPullActive(false);
          setPullProgress(0);
        }
      }, 220);
    };
    const canTrigger = () => {
      if (typeof window === "undefined") return false;
      return window.scrollY <= 0;
    };
    const trigger = () => {
      const now = Date.now();
      if (now - lastPullRefreshAtRef.current < PULL_REFRESH_COOLDOWN_MS) return;
      lastPullRefreshAtRef.current = now;
      setPullActive(true);
      setPullProgress(1);
      void refreshHomeByGesture();
    };

    const onTouchStart = (ev: TouchEvent) => {
      if (!canTrigger()) {
        pullTouchStartYRef.current = null;
        pullTriggeredRef.current = false;
        if (!homeRefreshInFlightRef.current) {
          setPullActive(false);
          setPullProgress(0);
        }
        return;
      }
      pullTouchStartYRef.current = ev.touches?.[0]?.clientY ?? null;
      pullTriggeredRef.current = false;
      setPullActive(true);
      setPullProgress(0);
    };

    const onTouchMove = (ev: TouchEvent) => {
      if (pullTouchStartYRef.current === null || pullTriggeredRef.current || !canTrigger()) return;
      const currentY = ev.touches?.[0]?.clientY ?? pullTouchStartYRef.current;
      const delta = Math.max(0, currentY - pullTouchStartYRef.current);
      const progress = Math.max(0, Math.min(1, delta / PULL_REFRESH_TOUCH_THRESHOLD_PX));
      setPullActive(progress > 0);
      setPullProgress(progress);
      if (delta >= PULL_REFRESH_TOUCH_THRESHOLD_PX) {
        pullTriggeredRef.current = true;
        trigger();
      }
    };

    const onTouchEnd = () => {
      pullTouchStartYRef.current = null;
      pullTriggeredRef.current = false;
      if (!homeRefreshInFlightRef.current) {
        setPullActive(false);
        setPullProgress(0);
      }
    };

    const onWheel = (ev: WheelEvent) => {
      if (!canTrigger()) {
        pullWheelAccumRef.current = 0;
        clearWheelResetTimer();
        if (!homeRefreshInFlightRef.current) {
          setPullActive(false);
          setPullProgress(0);
        }
        return;
      }
      if (ev.deltaY < 0) {
        pullWheelAccumRef.current += Math.abs(ev.deltaY);
        const progress = Math.max(0, Math.min(1, pullWheelAccumRef.current / PULL_REFRESH_WHEEL_THRESHOLD));
        setPullActive(progress > 0);
        setPullProgress(progress);
        if (pullWheelAccumRef.current >= PULL_REFRESH_WHEEL_THRESHOLD) {
          pullWheelAccumRef.current = 0;
          clearWheelResetTimer();
          trigger();
          return;
        }
        scheduleWheelReset();
      } else {
        pullWheelAccumRef.current = 0;
        clearWheelResetTimer();
        if (!homeRefreshInFlightRef.current) {
          setPullActive(false);
          setPullProgress(0);
        }
      }
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("wheel", onWheel);
      clearWheelResetTimer();
      pullTouchStartYRef.current = null;
      pullTriggeredRef.current = false;
      pullWheelAccumRef.current = 0;
      if (!homeRefreshInFlightRef.current) {
        setPullActive(false);
        setPullProgress(0);
      }
    };
  }, [refreshHomeByGesture, tab]);

  const onWithdraw = useCallback(async () => {
    if (withdrawBusy) return;
    setWithdrawStatusTone("running");
    setWithdrawStatusLines([]);
    appendWithdrawStatus(t.settings.withdrawStatusStarting);
    const amountUsdInput = withdrawUsdAmount.trim();
    const toAddressInput = withdrawAddress.trim();
    const amountUsdNum = Number(amountUsdInput);
    if (!amountUsdInput || !/^\d+(\.\d+)?$/.test(amountUsdInput) || !Number.isFinite(amountUsdNum) || amountUsdNum <= 0) {
      setWithdrawStatusTone("error");
      appendWithdrawStatus(`${t.settings.withdrawStatusFailed} [input]: invalid_usd_amount`);
      setMsg("invalid_usd_amount");
      return;
    }
    if (!lybiUsdPrice || lybiUsdPrice <= 0) {
      setWithdrawStatusTone("error");
      appendWithdrawStatus(`${t.settings.withdrawStatusFailed} [price]: lybi_price_unavailable`);
      setMsg(t.settings.withdrawPriceMissing);
      return;
    }
    const amountLybiRounded = Math.floor((amountUsdNum / lybiUsdPrice) * 1_000_000) / 1_000_000;
    if (!Number.isFinite(amountLybiRounded) || amountLybiRounded <= 0) {
      setWithdrawStatusTone("error");
      appendWithdrawStatus(`${t.settings.withdrawStatusFailed} [input]: usd_amount_too_small`);
      setMsg("usd_amount_too_small");
      return;
    }
    if (amountLybiRounded > availableLybi + 0.0000005) {
      setWithdrawStatusTone("error");
      appendWithdrawStatus(`${t.settings.withdrawStatusFailed} [balance]: insufficient_lybi_balance`);
      setMsg("insufficient_lybi_balance");
      return;
    }
    if (!hasRecommendedAda) {
      setWithdrawStatusTone("error");
      appendWithdrawStatus(`${t.settings.withdrawStatusFailed} [fees]: insufficient_ada_for_fees`);
      setMsg("insufficient_ada_for_fees");
      return;
    }
    if (!isCardanoAddress(toAddressInput)) {
      setWithdrawStatusTone("error");
      appendWithdrawStatus(`${t.settings.withdrawStatusFailed} [address]: invalid_destination_address`);
      setMsg("invalid_destination_address");
      return;
    }

    setWithdrawBusy(true);
    setMsg(null);
    try {
      appendWithdrawStatus(t.settings.withdrawStatusPasskey);
      const passkeyIdentifier = String(me?.user?.username ?? me?.user?.phone ?? "").trim();
      if (!passkeyIdentifier) {
        setWithdrawStatusTone("error");
        appendWithdrawStatus(`${t.settings.withdrawStatusFailed} [passkey]: passkey_identifier_required`);
        setMsg("passkey_identifier_required");
        return;
      }
      const authResult = await authenticatePasskeyForAction(passkeyIdentifier, {
        requireLocalSeed: false,
        walletAddress: me?.wallet ?? null,
      });
      if (!authResult.ok) {
        setWithdrawStatusTone("error");
        appendWithdrawStatus(`${t.settings.withdrawStatusFailed} [passkey]: ${authResult.error}`);
        setMsg(`${t.login.passkeyError}: ${authResult.error}`);
        return;
      }
      appendWithdrawStatus(t.settings.withdrawStatusPasskeyOk);

      appendWithdrawStatus(t.settings.withdrawStatusSeed);
      let seedRecord = await resolveLocalSeedForCredential({
        credentialId: authResult.credentialId,
        walletAddress: me?.wallet,
      });
      if (!seedRecord) {
        appendWithdrawStatus(t.settings.withdrawStatusSeedRecovering);
        seedRecord = await recoverSeedToDevice(authResult.credentialId);
      }
      if (!seedRecord?.mnemonic) {
        setWithdrawStatusTone("error");
        appendWithdrawStatus(`${t.settings.withdrawStatusFailed} [seed]: seed_not_found_on_device`);
        setMsg("seed_not_found_on_device");
        return;
      }
      appendWithdrawStatus(t.settings.withdrawStatusSeedOk);

      appendWithdrawStatus(t.settings.withdrawStatusContext);
      const ctxRes = await fetch("/api/me/withdraw/context", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          amountLybi: amountLybiRounded.toFixed(6),
          toAddress: toAddressInput,
        }),
      });
      const ctxPayload = await ctxRes.json().catch(() => null) as
        | (WithdrawContextPayload & { error?: string; availableAdaLovelace?: string; requiredAdaLovelace?: string; availableRaw?: string })
        | { error?: string; detail?: string; availableAdaLovelace?: string; requiredAdaLovelace?: string; availableRaw?: string; requiredRaw?: string }
        | null;
      if (!ctxRes.ok || !ctxPayload || !("walletAddress" in ctxPayload)) {
        const errCode = ctxPayload && "error" in ctxPayload ? String(ctxPayload.error ?? "withdraw_context_failed") : "withdraw_context_failed";
        if (errCode === "insufficient_ada_for_fees") {
          const available = Number(ctxPayload?.availableAdaLovelace ?? 0) / 1_000_000;
          const required = Number(ctxPayload?.requiredAdaLovelace ?? 0) / 1_000_000;
          setWithdrawStatusTone("error");
          appendWithdrawStatus(`${t.settings.withdrawStatusFailed} [context]: insufficient_ada_for_fees (${available.toFixed(6)} / ${required.toFixed(6)} ADA)`);
          setMsg(`insufficient_ada_for_fees: ₳${available.toFixed(6)} / ₳${required.toFixed(6)}`);
          return;
        }
        setWithdrawStatusTone("error");
        appendWithdrawStatus(`${t.settings.withdrawStatusFailed} [context]: ${errCode}`);
        setMsg(errCode);
        return;
      }
      appendWithdrawStatus(t.settings.withdrawStatusContextOk);

      appendWithdrawStatus(t.settings.withdrawStatusSigning);
      const signedTxHex = await buildSignedLybiWithdrawTx(seedRecord.mnemonic, ctxPayload);
      appendWithdrawStatus(t.settings.withdrawStatusSigningOk);

      appendWithdrawStatus(t.settings.withdrawStatusSubmitting);
      const submitRes = await fetch("/api/me/withdraw/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          intentId: ctxPayload.intentId,
          txCborHex: signedTxHex,
          toAddress: ctxPayload.toAddress,
          amountRaw: ctxPayload.amountRaw,
        }),
      });
      const submitPayload = await submitRes.json().catch(() => null) as
        | { ok?: boolean; txHash?: string; error?: string; detail?: string }
        | null;
      if (!submitRes.ok || !submitPayload?.ok || !submitPayload.txHash) {
        const detail = submitPayload?.detail ? `: ${submitPayload.detail}` : "";
        const code = submitPayload?.error ?? "withdraw_submit_failed";
        setWithdrawStatusTone("error");
        appendWithdrawStatus(`${t.settings.withdrawStatusFailed} [submit]: ${code}${detail}`);
        setMsg(`${code}${detail}`);
        return;
      }

      setWithdrawUsdAmount("");
      setWithdrawAddress("");
      setWithdrawStatusTone("ok");
      appendWithdrawStatus(`${t.settings.withdrawStatusDone}: ${submitPayload.txHash}`);
      setMsg(`${t.messages.withdrawSubmitted}: ${submitPayload.txHash.slice(0, 16)}...`);
      appendWithdrawStatus(t.settings.withdrawStatusRefreshingBalances);
      const baselineLybiRaw = toBigIntOrZero(me?.lybi ?? "0");
      const baselineAdaLovelace = toBigIntOrZero(me?.adaLovelace ?? "0");
      let balancesUpdated = false;
      for (let i = 0; i < WITHDRAW_BALANCE_POLL_DELAYS_MS.length; i += 1) {
        const waitMs = WITHDRAW_BALANCE_POLL_DELAYS_MS[i];
        if (waitMs > 0) await sleep(waitMs);
        const refreshed = await requestForcedDashboardRefresh({
          includeComposition: tab === "position",
          includeReferral: true,
          includePrice: true,
        });
        if (!refreshed?.me) {
          appendWithdrawStatus(`${t.settings.withdrawStatusBalanceRefreshFailed} (${i + 1}/${WITHDRAW_BALANCE_POLL_DELAYS_MS.length})`);
          continue;
        }
        const refreshedLybiRaw = toBigIntOrZero(refreshed.me.lybi ?? "0");
        const refreshedAdaLovelace = toBigIntOrZero(refreshed.me.adaLovelace ?? "0");
        const balanceChanged =
          refreshedLybiRaw !== baselineLybiRaw
          || refreshedAdaLovelace !== baselineAdaLovelace;
        if (balanceChanged) {
          balancesUpdated = true;
          appendWithdrawStatus(t.settings.withdrawStatusBalanceRefreshOk);
          break;
        }
        if (i < WITHDRAW_BALANCE_POLL_DELAYS_MS.length - 1) {
          appendWithdrawStatus(`${t.settings.withdrawStatusBalanceRefreshPending} (${i + 1}/${WITHDRAW_BALANCE_POLL_DELAYS_MS.length})`);
        }
      }
      if (!balancesUpdated) {
        appendWithdrawStatus(t.settings.withdrawStatusBalanceRefreshPending);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : t.messages.error;
      setWithdrawStatusTone("error");
      appendWithdrawStatus(`${t.settings.withdrawStatusFailed} [exception]: ${message}`);
      setMsg(message);
    } finally {
      setWithdrawBusy(false);
    }
  }, [withdrawBusy, appendWithdrawStatus, t.settings.withdrawStatusStarting, withdrawUsdAmount, withdrawAddress, lybiUsdPrice, availableLybi, hasRecommendedAda, t.settings.withdrawStatusFailed, t.settings.withdrawPriceMissing, t.login.passkeyError, me?.wallet, me?.lybi, me?.adaLovelace, me?.user?.phone, me?.user?.username, t.settings.withdrawStatusPasskey, t.settings.withdrawStatusPasskeyOk, t.settings.withdrawStatusSeed, t.settings.withdrawStatusSeedRecovering, t.settings.withdrawStatusSeedOk, t.settings.withdrawStatusContext, t.settings.withdrawStatusContextOk, t.settings.withdrawStatusSigning, t.settings.withdrawStatusSigningOk, t.settings.withdrawStatusSubmitting, t.settings.withdrawStatusDone, t.messages.withdrawSubmitted, t.settings.withdrawStatusRefreshingBalances, tab, requestForcedDashboardRefresh, t.settings.withdrawStatusBalanceRefreshFailed, t.settings.withdrawStatusBalanceRefreshOk, t.settings.withdrawStatusBalanceRefreshPending, t.messages.error]);

  const waHref = referral?.registerUrl
    ? `https://wa.me/?text=${encodeURIComponent(`Cashbridge invite: ${referral.registerUrl}`)}`
    : "#";
  const referralCodeValue = String(referral?.referralCode ?? me?.wallet ?? "").trim();

  useEffect(() => {
    let cancelled = false;
    if (!showReferralQr || !referralCodeValue) {
      setReferralQrDataUrl("");
      return;
    }
    void QRCode.toDataURL(referralCodeValue, {
      width: 256,
      margin: 1,
      errorCorrectionLevel: "M",
    })
      .then((url: string) => {
        if (!cancelled) setReferralQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setReferralQrDataUrl("");
      });
    return () => {
      cancelled = true;
    };
  }, [showReferralQr, referralCodeValue]);

  const activityTitle = (type: string): string => {
    if (type === "DEPOSIT") return t.home.activityDeposit;
    if (type === "WITHDRAWAL") return t.home.activityWithdrawal;
    if (type === "DAILY_INTEREST") return t.home.activityInterest;
    if (type === "REFERRAL_BONUS") return t.home.activityReferralBonus;
    return t.home.activityUnknown;
  };

  const notificationTitle = (item: NonNullable<MeResponse["notifications"]>[number]): string => {
    const activityType = item.payload?.activityType;
    if (activityType) return activityTitle(activityType);
    return item.title || t.home.activityUnknown;
  };

  return (
    <div className="dashboard-shell">
      <nav className="navbar">
        <span className="navbar-logo">{t.appName}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <LanguageToggle lang={lang} setLang={setLang} />
        </div>
      </nav>

      <div className="container dashboard-shell__content">
        {loading && <p className="muted">{t.home.loading}</p>}
        {!loading && tab === "home" && (
          <section className="card card-elevated home-card">
            <h2 className="section-title">{t.home.title}</h2>
            <div
              className={`pull-indicator ${pullActive ? "is-active" : ""} ${homeRefreshBusy ? "is-refreshing" : ""}`}
              aria-hidden="true"
            >
              <div
                className="pull-indicator__ring"
                style={{
                  background: `conic-gradient(#ff385c ${Math.round(pullProgressClamped * 360)}deg, rgba(0, 0, 0, 0.12) 0deg)`,
                }}
              >
                <span
                  className="pull-indicator__arrow"
                  style={{ transform: `rotate(${Math.round(pullProgressClamped * 180)}deg)` }}
                >
                  ↓
                </span>
              </div>
            </div>
            <div className="usd-live">
              <span className="usd-live__currency">$</span>
              <span className="usd-live__int">{parts.intPart}</span>
              <span className="usd-live__dec">.{parts.decimals}</span>
            </div>
            <div className="home-metrics">
              <div>
                <span className="field-label">{t.home.bonus}</span>
                <span className="field-value">${(me?.bonusUsd ?? 0).toFixed(2)}</span>
              </div>
              <div>
                <span className="field-label">{t.home.apr}</span>
                <span className="field-value">
                  {annualApr !== null && annualApr !== undefined ? `${(annualApr * 100).toFixed(2)}%` : t.home.noData}
                </span>
              </div>
            </div>

            <div className="home-notifications">
              <div className="home-notifications__header">
                <h3 className="section-title">{t.home.notificationsTitle}</h3>
                <div className="home-notifications__actions">
                  {notificationsUnread > 0 && (
                    <span className="home-notifications__badge" aria-label={`${notificationsUnread} unread`}>
                      {notificationsUnread}
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void onMarkAllNotificationsRead()}
                    disabled={notificationsBusy || notificationsUnread <= 0}
                  >
                    {notificationsBusy ? t.home.notificationsMarking : t.home.notificationsMarkAll}
                  </button>
                </div>
              </div>
              {notificationRows.length === 0 && <p className="muted">{t.home.notificationsEmpty}</p>}
              {notificationRows.length > 0 && (
                <div className="activity-list">
                  {notificationRows.map((item) => {
                    const txHash = item.payload?.txHash ?? null;
                    const canOpenTx = Boolean(txHash);
                    const amountUsd = item.payload?.amountUsd ?? null;
                    const isWithdrawal = item.payload?.activityType === "WITHDRAWAL";
                    const content = (
                      <>
                        <div>
                          <p className="activity-item__title">
                            {notificationTitle(item)}
                            {!item.readAt && <span className="notification-dot" aria-hidden="true" />}
                          </p>
                          <p className="activity-item__meta">
                            {formatSnapshotDateTime(item.createdAt, lang === "es" ? "es-AR" : "en-US")}
                          </p>
                        </div>
                        <div className={`activity-item__amount ${isWithdrawal ? "is-negative" : "is-positive"}`}>
                          {amountUsd !== null && Number.isFinite(amountUsd)
                            ? `${isWithdrawal ? "-" : "+"}$${Math.abs(amountUsd).toFixed(
                              item.payload?.activityType === "DAILY_INTEREST" ? 7 : 2,
                            )}`
                            : "•"}
                        </div>
                      </>
                    );
                    if (canOpenTx && txHash) {
                      return (
                        <a
                          className="activity-item activity-item--link"
                          key={`notif-${item.id}`}
                          href={`https://cexplorer.io/tx/${txHash}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {content}
                        </a>
                      );
                    }
                    return (
                      <div className="activity-item" key={`notif-${item.id}`}>
                        {content}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="home-activity">
              <h3 className="section-title">{t.home.activityTitle}</h3>
              {activityRows.length === 0 && <p className="muted">{t.home.activityEmpty}</p>}
              {activityRows.length > 0 && (
                <div className="activity-list">
                  {activityRows.map((item) => {
                    const isWithdrawal = item.type === "WITHDRAWAL";
                    const canOpenTx = Boolean(item.txHash) && (item.type === "DEPOSIT" || item.type === "WITHDRAWAL");
                    const sign = isWithdrawal ? "-" : "+";
                    const decimals = item.type === "DAILY_INTEREST" ? 7 : 2;
                    const content = (
                      <>
                        <div>
                          <p className="activity-item__title">{activityTitle(item.type)}</p>
                          <p className="activity-item__meta">{formatActivityDate(item.date, lang === "es" ? "es-AR" : "en-US")}</p>
                        </div>
                        <div className={`activity-item__amount ${isWithdrawal ? "is-negative" : "is-positive"}`}>
                          {sign}${Math.abs(item.amountUsd ?? 0).toFixed(decimals)}
                        </div>
                      </>
                    );
                    if (canOpenTx && item.txHash) {
                      return (
                        <a
                          className="activity-item activity-item--link"
                          key={item.id}
                          href={`https://cexplorer.io/tx/${item.txHash}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {content}
                        </a>
                      );
                    }
                    return (
                      <div className="activity-item" key={item.id}>
                        {content}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        )}

        {!loading && tab === "position" && (
          <section className="card card-elevated">
            <h2 className="section-title">{t.position.title}</h2>
            <p className="muted">{t.position.subtitle}</p>
            {!comp?.slices?.length && (
              <>
                <p className="muted">{t.position.empty}</p>
                <div className="muted text-sm" style={{ marginTop: 8, display: "grid", gap: 4 }}>
                  <p>{t.position.currentSource}: <strong>{compMeta?.source ?? "—"}</strong></p>
                  <p>{t.position.unavailableReason}: <strong>{compMeta?.reasonCode ?? "unknown_or_untrusted_source"}</strong></p>
                  <p>
                    {t.position.lastTrustedSnapshot}:{" "}
                    <strong>
                      {compMeta?.lastTrustedAsOf
                        ? formatSnapshotDateTime(compMeta.lastTrustedAsOf, lang === "es" ? "es-AR" : "en-US")
                        : t.position.noTrustedSnapshot}
                    </strong>
                  </p>
                </div>
              </>
            )}
            {!!comp?.slices?.length && (
              <div className="position-layout">
                <div className="pie-chart" style={{ background: pieBackground }} />
                <div className="pie-legend">
                  {comp.slices.map((slice, idx) => (
                    <div className="pie-legend__row" key={`${slice.symbol}-${idx}`}>
                      <span>{slice.label}</span>
                      <strong>
                        {slice.percent.toFixed(2)}% · {t.position.apyAsset}:{" "}
                        {typeof slice.aprAnnual === "number" && Number.isFinite(slice.aprAnnual)
                          ? `${(slice.aprAnnual * 100).toFixed(2)}%`
                          : "—"}
                      </strong>
                    </div>
                  ))}
                  <p className="muted text-xs" style={{ marginTop: 8 }}>
                    {t.position.source}: {comp.source}
                  </p>
                </div>
              </div>
            )}
            <div className="position-about">
              <p className="field-label">{t.position.aboutTitle}</p>
              <p className="muted text-sm">{t.position.aboutText}</p>
            </div>
          </section>
        )}

        {!loading && tab === "settings" && (
          <section className="card card-elevated">
            <div className={`copy-toast ${depositToastVisible ? "is-visible" : ""}`} aria-live="polite">
              {t.settings.depositCopiedToast}
            </div>
            <h2 className="section-title">{t.settings.title}</h2>

            <div className="settings-grid">
              <div>
                <div className="settings-actions settings-actions--stack">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={onCopyDepositAddress}
                    disabled={!me?.wallet}
                  >
                    {t.settings.depositPrimary}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setWithdrawOpen((prev) => !prev)}
                    disabled={!me?.wallet}
                  >
                    {t.settings.withdrawPrimary}
                  </button>
                </div>

                {withdrawOpen && (
                  <form
                    className="settings-form"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      await onWithdraw();
                    }}
                  >
                    <div className="withdraw-amount-row">
                      <input
                        className="input"
                        type="number"
                        step="0.0001"
                        min="0"
                        inputMode="decimal"
                        value={withdrawUsdAmount}
                        onChange={(e) => setWithdrawUsdAmount(e.target.value)}
                        placeholder={t.settings.withdrawAmount}
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm withdraw-max-btn"
                        onClick={() => setWithdrawUsdAmount(maxWithdrawUsd.toFixed(4))}
                        disabled={maxWithdrawUsd <= 0}
                      >
                        {t.settings.withdrawMax}
                      </button>
                    </div>
                    <p className="muted text-xs">
                      {t.settings.withdrawEstimatedLybi}:{" "}
                      <strong>{withdrawLybiEstimate !== null ? withdrawLybiEstimate.toFixed(6) : "—"}</strong>
                    </p>
                    <input
                      className="input"
                      value={withdrawAddress}
                      onChange={(e) => setWithdrawAddress(e.target.value)}
                      placeholder={t.settings.withdrawAddress}
                    />
                    {!lybiUsdPrice && (
                      <p className="withdraw-warning">{t.settings.withdrawPriceMissing}</p>
                    )}
                    {!hasRecommendedAda && (
                      <p className="withdraw-warning">{t.settings.insufficientAdaHint}</p>
                    )}
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={withdrawBusy || !me?.wallet || availableLybi <= 0 || !hasRecommendedAda || !lybiUsdPrice}
                    >
                      {withdrawBusy ? t.settings.withdrawConfirming : t.settings.withdrawConfirm}
                    </button>
                    <div className={`withdraw-status withdraw-status--${withdrawStatusTone}`}>
                      <p className="field-label">{t.settings.withdrawStatusTitle}</p>
                      {withdrawStatusLines.length === 0 && (
                        <p className="muted text-xs">{t.settings.withdrawStatusIdle}</p>
                      )}
                      {withdrawStatusLines.length > 0 && (
                        <div className="withdraw-status__list">
                          {withdrawStatusLines.map((line, idx) => (
                            <p key={`${line}-${idx}`} className="withdraw-status__line">{line}</p>
                          ))}
                        </div>
                      )}
                    </div>
                  </form>
                )}
                <div className="muted text-xs" style={{ display: "grid", gap: 4, marginTop: 8 }}>
                  <p>{t.settings.availableLybi}: <strong>{availableLybi.toFixed(6)}</strong></p>
                  <p>{t.settings.adaBalance}: <strong>₳{availableAda.toFixed(6)}</strong></p>
                  <p>{t.settings.minAdaRecommended}: <strong>₳{ADA_MIN_RECOMMENDED.toFixed(2)}</strong></p>
                </div>
              </div>

              <div>
                <p className="field-label">{t.settings.prices}</p>
                <div style={{ display: "grid", gap: 4, marginTop: 8 }}>
                  <p>{t.settings.adaPrice}: <strong>{price?.adaUsd != null ? `$${price.adaUsd.toFixed(4)}` : "—"}</strong></p>
                  <p>{t.settings.lybiAdaPrice}: <strong>{price?.navAda != null ? price.navAda.toFixed(2) : "—"}</strong></p>
                  <p>{t.settings.lybiUsdPrice}: <strong>{price?.navUsd != null ? `$${price.navUsd.toFixed(2)}` : "—"}</strong></p>
                </div>
              </div>

              <div>
                <p className="field-label">{t.settings.profile}</p>
                {!nameEditing && nameDraft.trim().length > 0 && (
                  <div className="profile-name-row">
                    <p className="profile-name-value">{nameDraft.trim()}</p>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setNameEditing(true)}
                      aria-label={t.settings.profileEdit}
                      title={t.settings.profileEdit}
                    >
                      {iconPencil()}
                    </button>
                  </div>
                )}
                {(nameEditing || nameDraft.trim().length === 0) && (
                  <form
                    className="settings-form"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      await saveProfile();
                    }}
                  >
                    {nameDraft.trim().length > 0 && (
                      <p className="muted text-xs">{t.settings.profileEditing}</p>
                    )}
                    <input
                      className="input"
                      name="name"
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                      placeholder={t.settings.name}
                    />
                    <button type="submit" className="btn btn-primary" disabled={nameDraft.trim().length === 0}>
                      {t.settings.saveProfile}
                    </button>
                  </form>
                )}
              </div>

              <div>
                <p className="field-label">{t.settings.passkeys}</p>
                <p>
                  {t.settings.passkeysRegistered}: <strong>{passkeyCount ?? "—"}</strong>
                </p>
                <div className="settings-actions" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={onRegisterPasskey}
                    disabled={passkeyBusy}
                  >
                    {passkeyBusy ? t.settings.passkeyRegistering : t.settings.passkeyRegister}
                  </button>
                </div>
                <div className="settings-actions" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setShowPasskeyList((prev) => !prev)}
                  >
                    {showPasskeyList ? t.settings.passkeyHideRegistered : t.settings.passkeyShowRegistered}
                  </button>
                </div>
                {showPasskeyList && (
                  <div className="muted text-xs" style={{ display: "grid", gap: 6, marginTop: 10 }}>
                    {passkeyItems.length === 0 && <p>{t.settings.passkeyListEmpty}</p>}
                    {passkeyItems.map((pk) => (
                      <div
                        key={`settings-pk-${pk.id}`}
                        style={{ border: "1px solid #E5E7EB", borderRadius: 10, padding: "8px 10px", background: "#FAFAFA" }}
                      >
                        <div><strong>{pk.credentialShort}</strong></div>
                        <div>{pk.deviceType ?? "—"}{pk.transports.length ? ` · ${pk.transports.join(", ")}` : ""}</div>
                        <div>{t.settings.passkeyLastUsedLabel}: {pk.lastUsedAt ? new Date(pk.lastUsedAt).toLocaleString() : "—"}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <p className="field-label">{t.settings.pushTitle}</p>
                <div className="muted text-xs" style={{ display: "grid", gap: 4, marginTop: 6 }}>
                  {!pushState?.supported && (
                    <p>{t.settings.pushUnsupported}</p>
                  )}
                  {pushState?.supported && !pushState.configured && (
                    <p>{t.settings.pushNotConfigured}</p>
                  )}
                  {pushState?.supported && pushState.configured && (
                    <>
                      <p>{t.settings.pushPermission}: <strong>{pushState.permission}</strong></p>
                      <p>{t.settings.pushThisDevice}: <strong>{pushState.deviceSubscribed ? t.settings.pushEnabledLabel : t.settings.pushDisabledLabel}</strong></p>
                      <p>{t.settings.pushRegisteredDevices}: <strong>{pushState.enabledSubscriptions}</strong></p>
                    </>
                  )}
                </div>
                <div className="settings-actions" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={pushState?.deviceSubscribed ? onDisablePush : onEnablePush}
                    disabled={pushBusy || !pushState?.supported}
                  >
                    {pushBusy
                      ? (pushState?.deviceSubscribed ? t.settings.pushDisabling : t.settings.pushEnabling)
                      : (pushState?.deviceSubscribed ? t.settings.pushDisable : t.settings.pushEnable)}
                  </button>
                </div>
              </div>

              <div>
                <p className="field-label">{t.settings.seedVault}</p>
                <div className="settings-actions" style={{ marginTop: 8 }}>
                  {!seedPhrase && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={onRevealSeedPhrase}
                      disabled={seedRevealBusy}
                    >
                      {seedRevealBusy ? t.settings.seedShowing : t.settings.seedShow}
                    </button>
                  )}
                  {seedPhrase && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setSeedPhrase(null)}
                    >
                      {t.settings.seedHide}
                    </button>
                  )}
                </div>
                {seedPhrase && (
                  <>
                    <p className="field-label" style={{ marginTop: 10 }}>{t.settings.seedTitle}</p>
                    <p className="seed-phrase">{seedPhrase}</p>
                  </>
                )}
                <p className="muted text-xs" style={{ marginTop: 8 }}>{t.settings.seedHint}</p>
              </div>

              <div>
                <p className="field-label">{t.settings.referrals}</p>
                <p className="muted text-xs" style={{ marginTop: 6 }}>
                  {t.settings.referralFeeAnnualTotal}: <strong>{formatUsd(referral?.referralFeeAnnualUsd ?? 0)}</strong>
                </p>
                <div className="settings-actions">
                  <button type="button" className="btn btn-secondary btn-sm" onClick={onCopyReferral}>{t.settings.copyLink}</button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setShowReferralQr((prev) => !prev)}
                    disabled={!referralCodeValue}
                  >
                    {showReferralQr ? t.settings.referralHideCode : t.settings.referralShowCode}
                  </button>
                  <a className="btn btn-primary btn-sm" href={waHref} target="_blank" rel="noopener noreferrer">
                    {t.settings.shareWhatsApp}
                  </a>
                </div>
                {showReferralQr && referralQrDataUrl && (
                  <div className="referral-qr-card">
                    <p className="field-label">{t.settings.referralQrTitle}</p>
                    <Image
                      src={referralQrDataUrl}
                      alt={t.settings.referralQrAlt}
                      className="referral-qr-card__image"
                      width={192}
                      height={192}
                      unoptimized
                    />
                    <p className="muted text-xs">{t.settings.referralQrHint}</p>
                  </div>
                )}
                <p className="field-label" style={{ marginTop: 10 }}>{t.settings.referralTreeTitle}</p>
                {(!referral?.tree || referral.tree.length === 0) && (
                  <p className="muted text-xs">{t.settings.referralTreeEmpty}</p>
                )}
                {!!referral?.tree?.length && (
                  <ul className="referral-tree">
                    {referral.tree.map((node) => (
                      <li key={node.id} className="referral-tree__item">
                        <details>
                          <summary className="referral-node">
                            <span className="referral-node__name">{referralDisplayName(node)}</span>
                            <span className="muted text-xs">
                              {formatUsd(node.depositedUsd)} · {formatLybi(node.depositedLybi)} LYBI
                            </span>
                          </summary>
                          <div className="referral-children">
                            <div className="muted text-xs" style={{ display: "grid", gap: 3 }}>
                              <p>{t.settings.referralDepositAmount}: <strong>{formatUsd(node.depositedUsd)}</strong></p>
                              <p>{t.settings.referralWalletLybi}: <strong>{formatLybi(node.depositedLybi)} LYBI</strong></p>
                              <p>{t.settings.referralFeeAnnual}: <strong>{formatUsd(node.referralFeeAnnualUsd)}</strong></p>
                              <p>{t.settings.referralJoinedAt}: <strong>{formatSnapshotDateTime(node.createdAt, lang === "es" ? "es-AR" : "en-US")}</strong></p>
                              <p>{t.settings.referralAmbassador}: <strong>{node.isAmbassador ? t.settings.referralAmbassadorYes : t.settings.referralAmbassadorNo}</strong></p>
                            </div>
                            <div className="settings-actions" style={{ marginTop: 8 }}>
                              <input
                                className="input"
                                value={referralAliasDraft[node.id] ?? (node.alias ?? "")}
                                onChange={(e) => setReferralAliasDraft((prev) => ({ ...prev, [node.id]: e.target.value }))}
                                placeholder={t.settings.referralAliasPlaceholder}
                                maxLength={80}
                              />
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => void onSaveReferralAlias(node.id)}
                                disabled={Boolean(referralAliasSaving[node.id])}
                              >
                                {referralAliasSaving[node.id] ? t.settings.referralAliasSaving : t.settings.referralAliasSave}
                              </button>
                            </div>
                            {node.children.length > 0 && (
                              <div style={{ marginTop: 8 }}>
                                <p className="field-label">{t.settings.referralChildrenLabel}</p>
                                <ul className="referral-tree referral-tree--nested">
                                  {node.children.map((child) => (
                                    <li key={child.id} className="referral-tree__item">
                                      <details>
                                        <summary className="referral-node">
                                          <span className="referral-node__name">{referralDisplayName(child)}</span>
                                          <span className="muted text-xs">
                                            {formatUsd(child.depositedUsd)} · {formatLybi(child.depositedLybi)} LYBI
                                          </span>
                                        </summary>
                                        <div className="referral-children">
                                          <div className="muted text-xs" style={{ display: "grid", gap: 3 }}>
                                            <p>{t.settings.referralDepositAmount}: <strong>{formatUsd(child.depositedUsd)}</strong></p>
                                            <p>{t.settings.referralWalletLybi}: <strong>{formatLybi(child.depositedLybi)} LYBI</strong></p>
                                            <p>{t.settings.referralFeeAnnual}: <strong>{formatUsd(child.referralFeeAnnualUsd)}</strong></p>
                                            <p>{t.settings.referralJoinedAt}: <strong>{formatSnapshotDateTime(child.createdAt, lang === "es" ? "es-AR" : "en-US")}</strong></p>
                                            <p>{t.settings.referralAmbassador}: <strong>{child.isAmbassador ? t.settings.referralAmbassadorYes : t.settings.referralAmbassadorNo}</strong></p>
                                          </div>
                                          <div className="settings-actions" style={{ marginTop: 8 }}>
                                            <input
                                              className="input"
                                              value={referralAliasDraft[child.id] ?? (child.alias ?? "")}
                                              onChange={(e) => setReferralAliasDraft((prev) => ({ ...prev, [child.id]: e.target.value }))}
                                              placeholder={t.settings.referralAliasPlaceholder}
                                              maxLength={80}
                                            />
                                            <button
                                              type="button"
                                              className="btn btn-secondary btn-sm"
                                              onClick={() => void onSaveReferralAlias(child.id)}
                                              disabled={Boolean(referralAliasSaving[child.id])}
                                            >
                                              {referralAliasSaving[child.id] ? t.settings.referralAliasSaving : t.settings.referralAliasSave}
                                            </button>
                                          </div>
                                        </div>
                                      </details>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>
                        </details>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <form method="POST" action="/api/auth/logout">
                  <button type="submit" className="btn btn-secondary">{t.settings.logout}</button>
                </form>
              </div>

              <div>
                <p className="field-label">{t.settings.deleteAccountTitle}</p>
                <p className="muted text-xs" style={{ marginTop: 6 }}>
                  {t.settings.deleteAccountWarning}
                </p>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={onDeleteAccount}
                    disabled={deleteBusy}
                  >
                    {deleteBusy ? t.settings.deleteAccountDeleting : t.settings.deleteAccountButton}
                  </button>
                </div>
              </div>
            </div>

            <div style={{ marginTop: 16 }}>
              <p className="field-label">{t.settings.lastAction}</p>
              <p className="muted text-sm">{msg ?? t.settings.lastActionEmpty}</p>
            </div>
          </section>
        )}
      </div>

      <div className="bottom-nav">
        <button className={`bottom-nav__btn ${tab === "home" ? "is-active" : ""}`} onClick={() => setTab("home")}>
          {t.nav.home}
        </button>
        <button className={`bottom-nav__btn ${tab === "position" ? "is-active" : ""}`} onClick={() => setTab("position")}>
          {t.nav.position}
        </button>
        <button className={`bottom-nav__btn ${tab === "settings" ? "is-active" : ""}`} onClick={() => setTab("settings")}>
          {t.nav.settings}
        </button>
      </div>
    </div>
  );
}
