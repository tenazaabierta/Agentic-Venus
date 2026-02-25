"use client";

/**
 * PositionCard — Client Component
 *
 * Shows the user's LYBI position with:
 *   - LYBI balance (6 decimal places, fixed from blockchain)
 *   - ADA value from MAYZ dapp (primary price source)
 *   - USD equivalent (ADA × ADA/USD rate)
 *   - Animated USD value that grows at the current APR every 10ms
 *   - Polls /api/lybi-price every 60s for fresh data
 *   - Current LYBI price always visible at the top
 */

import { useEffect, useRef, useState } from "react";

const LYBI_DECIMALS = 6;
const POLL_INTERVAL_MS = 60_000;
const ANIM_INTERVAL_MS = 10;

interface Props {
  lybi: string;
  initialNav: number;
  initialApr: number | null;
  blockfrostError: string | null;
}

function formatLybi(raw: string): string {
  const n = Number(raw) / Math.pow(10, LYBI_DECIMALS);
  return n.toFixed(6);
}

function formatAda(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const parts = value.toFixed(2).split(".");
  const intPart = Number(parts[0]).toLocaleString("en-US");
  return `₳ ${intPart}.${parts[1]}`;
}

function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return "$—";
  const parts = value.toFixed(2).split(".");
  const intPart = Number(parts[0]).toLocaleString("en-US");
  return `$${intPart}.${parts[1]}`;
}

export function PositionCard({ lybi, initialNav, initialApr, blockfrostError }: Props) {
  const lybiAdjusted = Number(lybi) / Math.pow(10, LYBI_DECIMALS);
  const baseUsd = lybiAdjusted * initialNav;

  const navRef = useRef(initialNav);
  const aprRef = useRef(initialApr);
  const baseUsdRef = useRef(baseUsd);
  const baseTimeRef = useRef(Date.now());

  const [displayUsd, setDisplayUsd] = useState(baseUsd);
  const [navAdaDisplay, setNavAdaDisplay] = useState<number | null>(null);
  const [navUsdDisplay, setNavUsdDisplay] = useState(initialNav);
  const [adaUsdDisplay, setAdaUsdDisplay] = useState<number | null>(null);
  const [aprDisplay, setAprDisplay] = useState(initialApr);
  const [priceSource, setPriceSource] = useState<"mayz" | "db" | null>(
    initialNav > 0 ? "db" : null,
  );
  const [loading, setLoading] = useState(true);

  // Animation loop: update USD value every 10ms
  useEffect(() => {
    const interval = setInterval(() => {
      const apr = aprRef.current;
      const base = baseUsdRef.current;
      if (!apr || apr <= 0 || base <= 0) {
        setDisplayUsd(base);
        return;
      }
      const ratePerMs = apr / (365 * 24 * 60 * 60 * 1000);
      const elapsed = Date.now() - baseTimeRef.current;
      setDisplayUsd(base * Math.pow(1 + ratePerMs, elapsed));
    }, ANIM_INTERVAL_MS);
    return () => clearInterval(interval);
  }, []);

  // Price polling: fetch /api/lybi-price every 60s
  useEffect(() => {
    const poll = async () => {
      try {
        const res = await fetch("/api/lybi-price", { cache: "no-store" });
        if (!res.ok) return;
        const data: {
          navAda: number | null;
          navUsd: number | null;
          adaUsd: number | null;
          apr: number | null;
          source: "mayz" | "db";
        } = await res.json();

        // Update ADA price
        if (data.navAda && data.navAda > 0) {
          setNavAdaDisplay(data.navAda);
        }
        if (data.adaUsd && data.adaUsd > 0) {
          setAdaUsdDisplay(data.adaUsd);
        }

        // Update USD value for animation
        const usdNav = data.navUsd ?? (data.navAda && data.adaUsd ? data.navAda * data.adaUsd : null);
        if (usdNav && usdNav > 0) {
          const newBase = lybiAdjusted * usdNav;
          baseUsdRef.current = newBase;
          baseTimeRef.current = Date.now();
          navRef.current = usdNav;
          aprRef.current = data.apr;
          setNavUsdDisplay(usdNav);
          setAprDisplay(data.apr);
        }

        setPriceSource(data.source);
      } catch {
        // Silently ignore
      } finally {
        setLoading(false);
      }
    };
    poll();
    const interval = setInterval(poll, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [lybiAdjusted]);

  const hasPosition = Number(lybi) > 0;
  const hasNav = (navAdaDisplay !== null && navAdaDisplay > 0) || navUsdDisplay > 0;

  // Compute display values
  const adaValue = navAdaDisplay !== null ? lybiAdjusted * navAdaDisplay : null;

  return (
    <div className="position-card">
      {/* Header */}
      <div className="position-card__header">
        <div>
          <h2 className="position-card__title">Your Position</h2>
          <p className="position-card__subtitle">LYBI Fund · Cardano</p>
        </div>
        <div className="position-card__badge-row">
          {priceSource === "mayz" && (
            <span className="live-badge">
              <span className="live-dot" />
              MAYZ Live
            </span>
          )}
          {priceSource === "db" && (
            <span className="live-badge" style={{ background: "#FFF8E1", color: "#F57F17" }}>
              DB Cache
            </span>
          )}
          {aprDisplay !== null && (
            <span className="apr-badge">
              {aprDisplay >= 0 ? "+" : ""}
              {(aprDisplay * 100).toFixed(2)}% APR
            </span>
          )}
        </div>
      </div>

      {/* Current LYBI price — always visible */}
      <div className="lybi-price-display">
        <span className="lybi-price-display__label">Current LYBI Price</span>
        <div className="lybi-price-display__values">
          {loading && !hasNav ? (
            <span className="lybi-price-display__loading">Fetching price...</span>
          ) : hasNav ? (
            <>
              {navAdaDisplay !== null && navAdaDisplay > 0 && (
                <span className="lybi-price-display__ada">
                  {formatAda(navAdaDisplay)}
                </span>
              )}
              {navUsdDisplay > 0 && (
                <span className="lybi-price-display__usd">
                  {formatUsd(navUsdDisplay)}
                </span>
              )}
            </>
          ) : (
            <span className="lybi-price-display__unavailable">
              No price data available — enter NAV in Admin panel
            </span>
          )}
        </div>
        {adaUsdDisplay !== null && adaUsdDisplay > 0 && (
          <span className="lybi-price-display__rate">
            ADA/USD: ${adaUsdDisplay.toFixed(4)}
          </span>
        )}
      </div>

      {/* Main metrics */}
      {hasPosition && (
        <div className="position-card__metrics">
          {/* LYBI Balance */}
          <div className="metric-block">
            <span className="metric-block__label">LYBI Balance</span>
            <span className="metric-block__value mono">
              {formatLybi(lybi)}{" "}
              <span className="metric-block__unit">LYBI</span>
            </span>
          </div>

          {/* ADA Value */}
          {adaValue !== null && adaValue > 0 && (
            <div className="metric-block metric-block--primary">
              <span className="metric-block__label">Value in ADA</span>
              <span className="metric-block__value metric-block__value--ada">
                {formatAda(adaValue)}
              </span>
              <span className="metric-block__sublabel">
                Price: {formatAda(navAdaDisplay!)} / LYBI
              </span>
            </div>
          )}

          {/* USD Value — animated */}
          {hasNav && (
            <div className="metric-block">
              <span className="metric-block__label">USD Equivalent</span>
              <span className="metric-block__value metric-block__value--animated">
                {formatUsd(displayUsd)}
              </span>
              {adaUsdDisplay !== null && adaUsdDisplay > 0 && (
                <span className="metric-block__sublabel">
                  ADA/USD: ${adaUsdDisplay.toFixed(4)}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* NAV row */}
      {hasPosition && hasNav && (
        <div className="position-card__nav-row">
          {navAdaDisplay !== null && navAdaDisplay > 0 && (
            <>
              <span className="position-card__nav-label">MAYZ Price</span>
              <span className="position-card__nav-value">
                {formatAda(navAdaDisplay)} / LYBI
              </span>
              <span className="position-card__nav-sep">·</span>
            </>
          )}
          {navUsdDisplay > 0 && (
            <>
              <span className="position-card__nav-label">USD</span>
              <span className="position-card__nav-value">
                {formatUsd(navUsdDisplay)} / LYBI
              </span>
            </>
          )}
          {aprDisplay !== null && (
            <>
              <span className="position-card__nav-sep">·</span>
              <span className="position-card__nav-label">Daily</span>
              <span className="position-card__nav-value">
                {(aprDisplay / 365 * 100).toFixed(4)}% / day
              </span>
            </>
          )}
        </div>
      )}

      {/* Source attribution */}
      {priceSource === "mayz" && <div className="position-card__source">Price from MAYZ Protocol</div>}

      {/* Empty/error states */}
      {!hasPosition && !blockfrostError && (
        <p className="position-card__empty">
          No LYBI tokens found in your wallet yet. The office will send tokens
          once your deposit is processed.
        </p>
      )}
      {blockfrostError && (
        <p className="position-card__error">
          Could not read blockchain balance: {blockfrostError}
        </p>
      )}
    </div>
  );
}
