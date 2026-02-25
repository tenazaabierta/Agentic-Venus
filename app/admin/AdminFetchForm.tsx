"use client";

import { FormEvent, useState } from "react";

type Props = {
  fetchKey: "ada_usd" | "lybi_price" | "nav" | "composition" | "apy";
};

export function AdminFetchForm({ fetchKey }: Props) {
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    if (busy) return;
    setBusy(true);
    // Server route performs the authoritative fetch from MAYZ.
    // Avoid browser-side fetch to external origin (CORS/intermittent failures).
    if (typeof window !== "undefined") {
      window.setTimeout(() => setBusy(false), 2500);
    }
  }

  return (
    <form method="POST" action="/api/admin/dashboard/fetch" style={{ margin: 0 }} onSubmit={onSubmit}>
      <input type="hidden" name="key" value={fetchKey} />
      <button className="btn btn-secondary btn-sm" type="submit" disabled={busy}>
        {busy ? "FETCHING..." : "FETCH"}
      </button>
    </form>
  );
}
