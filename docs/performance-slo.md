# Cashbridge Performance Targets

## Release SLO (single target per metric)
- LCP: <= 2.5s
- INP: <= 200ms
- TTFB (`/dashboard` first load): <= 500ms
- API latency p95 (`/api/dashboard`): <= 250ms

## User-facing Web Vitals (p75, last 24h)
- LCP:
  - Mobile (iOS/Android): <= 2.5s
  - Desktop: <= 1.8s
- INP:
  - Mobile (iOS/Android): <= 200ms
  - Desktop: <= 150ms
- TTFB (route `/dashboard`):
  - Mobile (4G): <= 500ms
  - Desktop: <= 300ms
- CLS:
  - All devices: <= 0.1

## API Latency Budgets (p95, last 24h)
- `/api/dashboard`: <= 250ms
- `/api/me`: <= 280ms
- `/api/lybi-price`: <= 220ms
- `/api/lybi-composition`: <= 260ms
- `/api/me/referral`: <= 180ms

## API Usage Budgets
- Blockfrost:
  - `/api/lybi-composition`: max 1 live fetch/day, otherwise DB cache.
  - `/api/me` balance lookup: daily cache + fast fallback to snapshot.
  - First LYBI deposit scan: max 1 attempt/day per wallet until found.
- Liqwid:
  - APR (supplyAPY) refresh max 1/day, then DB cache.

## Release Acceptance Checklist
1. Build and quality gates:
   - `npm run lint` passes.
   - `npx tsc --noEmit` passes.
2. Core flows:
   - Login succeeds.
   - Home shows total balance and APR.
   - Position shows composition or explicit fallback reason.
   - Settings shows wallet, ADA/LYBI prices, referral data.
3. Performance:
   - API p95 metrics stay within the latency budgets listed above.
   - No request storm in browser network (single `/api/dashboard` for initial load).
4. Data resilience:
   - If Blockfrost unavailable, app still renders from DB snapshot.
   - Composition and APR are served from DB cache after first daily attempt.
5. Mobile:
   - Validate on iOS Safari and Android Chrome (responsive layout + bottom tabs + no blocking interactions).
6. Versioning:
   - `APP_VERSION` bumped by `+0.1`.
   - Repo renamed to `cashbridge-codex-X` where `X` = `APP_VERSION`.
