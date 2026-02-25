"use client";

import { useReportWebVitals } from "next/web-vitals";

const SAMPLE_RATE_RAW = Number(process.env.NEXT_PUBLIC_VITALS_SAMPLE_RATE ?? "0");
const SAMPLE_RATE = Number.isFinite(SAMPLE_RATE_RAW) ? Math.max(0, Math.min(1, SAMPLE_RATE_RAW)) : 0;

function isMobileUA(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

export function WebVitalsReporter() {
  useReportWebVitals((metric) => {
    if (SAMPLE_RATE <= 0) return;

    const path = typeof window !== "undefined" ? window.location.pathname : "";
    const isTrackedPath = path.startsWith("/dashboard") || path.startsWith("/admin");
    if (!isTrackedPath) return;

    const shouldSend = metric.rating !== "good" || Math.random() < SAMPLE_RATE;
    if (!shouldSend) return;

    const payload = {
      name: metric.name,
      value: metric.value,
      rating: metric.rating,
      delta: metric.delta,
      id: metric.id,
      path,
      ua: typeof navigator !== "undefined" ? navigator.userAgent : "",
      isMobile: isMobileUA(),
    };

    const body = JSON.stringify(payload);
    if (typeof navigator !== "undefined" && navigator.sendBeacon) {
      const blob = new Blob([body], { type: "application/json" });
      navigator.sendBeacon("/api/vitals", blob);
      return;
    }

    void fetch("/api/vitals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => undefined);
  });

  return null;
}
