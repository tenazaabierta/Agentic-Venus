# Cashbridge (Clean Deploy Version)

This repository is designed to **deploy without monorepo/Docker/Railway build issues**:
- **Single Next.js app** (Frontend + API in one deploy)
- **No Prisma** (no migrations, no P2021 errors)
- **Postgres tables auto-create** on first request (`CREATE TABLE IF NOT EXISTS`)
- Reads **LYBI** balance from Cardano mainnet via **Blockfrost**
- Shows:
  - LYBI balance (tokens)
  - USD value (using recorded NAV in USD per LYBI)
  - APR (30-day annualized, based on NAV history)

---

## 1) Create Postgres (No devops)

Pick ONE:

### Option A — Vercel Postgres (recommended if you deploy on Vercel)
1. Go to Vercel dashboard → **Storage** → **Postgres**
2. Create a database
3. Copy the `DATABASE_URL` connection string

### Option B — Neon
1. Create a Neon project
2. Copy `DATABASE_URL` (make sure it includes `?sslmode=require`)

---

## 2) Deploy on Vercel (Frontend + API together)

1. Push this repo to GitHub
2. Vercel → **New Project** → Import the repo
3. In **Environment Variables**, add:

Required:
- `DATABASE_URL` = your Postgres URL
- `JWT_SECRET` = long random string (>= 32 chars)
- `PASSKEY_CHALLENGE_SECRET` = separate long random string (>= 32 chars)
- `SEED_BACKUP_SECRET` = long random string (>= 32 chars) used to encrypt automatic seed backups
- `ADMIN_SETUP_KEY` = long random string (>= 12 chars)
- `BLOCKFROST_PROJECT_ID` = your own Blockfrost project token (do not reuse shared/public tokens)
- `BLOCKFROST_BASE_URL` = `https://cardano-mainnet.blockfrost.io/api/v0`
- `LYBI_ASSET_UNIT` = `99bd60b03112617ef3b4a6f8339ccbf882e9c043bd3277df64e0e3dc4c6971776964205969656c642d42656172696e6720496e646578`
- `CRON_SECRET` = long random string (>= 24 chars) used to authorize hourly server-side refresh jobs

Recommended hardening:
- `ADMIN_BOOTSTRAP_ENABLED=0` in production (set `1` only for controlled bootstrap window)
- `DEBUG_API_ENABLED=0` in production
- `CRON_ALLOW_GET=0` in production (prefer POST only)
- `AGENT_API_KEY` = long random string (>= 24 chars) for agent tool endpoints

Security note:
- If a Blockfrost token was ever committed or shared publicly, rotate it immediately in Blockfrost and update all environments.
- Postgres TLS certificate verification is enabled by default; only set `DATABASE_SSL_INSECURE_SKIP_VERIFY=1` for temporary local troubleshooting.
- Passkey login/registration requires user verification (biometric/PIN) on the authenticator.
- Embedded wallet seeds are auto-backed-up in encrypted form after passkey authentication; restoration requires fresh passkey re-auth.

4. Deploy.

### Smoke test
Open:
- `https://YOUR_VERCEL_DOMAIN/api/health`

You should get:
```json
{ "ok": true }
```

---

## 3) One-time Admin Bootstrap (Office)

Open:
- `https://YOUR_VERCEL_DOMAIN/setup`

Enter:
- Setup Key = `ADMIN_SETUP_KEY`
- Admin phone
- Admin PIN

This creates the first ADMIN and logs you into `/admin`.

> Bootstrap only works if no ADMIN exists yet.

---

## 4) Office Flow (Day-to-day)

### Create client user
- Go to `/admin`
- Create user with:
  - phone
  - PIN
  - optional name

### Create Vespr wallet & assign
- Create a Vespr wallet for the client
- Copy the `addr1...` address
- In `/admin`, assign it to the user

### Send LYBI to client wallet
- Office sends LYBI tokens to `addr1...`

### Record NAV (USD per LYBI)
- In `/admin`, record daily NAV
- APR will show once you have at least one NAV >= 30 days old (or you can backfill historical NAV)

---

## 5) Client Flow

- Client opens `/login`
- Enters phone + PIN
- Sees `/dashboard`:
  - LYBI balance
  - Value in USD
  - APR

---

## Notes / Constraints (MVP)
- Value in USD requires NAV entries. The app does **not** scrape Mayz automatically yet (safer + deterministic).
- Blockfrost is used only for read-only wallet balances.
- LYBI/ADA price is fetched server-side from MAYZ and refreshed hourly via Vercel Cron (`/api/cron/hourly-lybi-price`).
- Admin Dashboard surfaces a warning if the hourly refresh is stale or using cache fallback.

---

## Agentic Reachability (v1)

This repo now includes a first **agent tool surface** under:
- `GET /api/agent/tools/capabilities`
- `GET /api/agent/tools/health`
- `GET /api/agent/tools/lybi-price-snapshot`

Auth model (v1):
- `Authorization: Bearer <AGENT_API_KEY>`
- Optional headers:
  - `x-agent-id: <agent-name>`
  - `x-request-id: <correlation-id>`
  - `x-agent-scopes: system.health.read,market.lybi.snapshot.read`

Example:
```bash
curl -H "Authorization: Bearer $AGENT_API_KEY" \
  -H "x-agent-id: openclaw-orchestrator" \
  -H "x-agent-scopes: system.health.read" \
  https://YOUR_VERCEL_DOMAIN/api/agent/tools/health
```

All agent endpoints are read-only in this first phase and return `Cache-Control: no-store`.

## Release Versioning

- Update `app/version.ts` by `+0.1` for each release.
- Keep repository names aligned with the visible app version using:

```bash
npm run release:rename-repo
```

- The command renames the remote GitHub repository to `cashbridge-codex-X` where `X` is `APP_VERSION`.
