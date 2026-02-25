# Implementation Guide

## Goal

This repository has been extended with a reusable Protofire "Agent-Ready Infrastructure" layer while preserving the original human-facing dApp architecture.

## What was added

- `agent/` capability catalog, schemas, manifest, and agent docs
- `apps/agent-gateway/` standalone HTTP + MCP server
- Guardrails: allowlists, caps, rate limits, session limits, prepare-only writes
- Audit logging (JSONL)
- Template config mode via `config/client.example.json` and `scripts/bootstrap-client.mjs`
- Tests for schema validation, guardrails, and read/write capabilities

## Architecture (Text Diagram)

```mermaid
flowchart LR
  A["Human User"] --> B["apps/evm (Existing dApp UI)"]
  B --> C["External Venus API / Protocol API"]
  B --> D["Subgraphs"]
  B --> E["RPC Endpoints"]
  B --> F["Wallet Signing"]

  G["Agent"] --> H["apps/agent-gateway (New)"]
  H --> I["agent/capabilities.json + schemas"]
  H --> C
  H --> J["Guardrails + Rate Limits + Session Caps"]
  H --> K["Audit Log (JSONL)"]
  H --> L["Human Approval / Signing (Default)"]
```

## Separation of Concerns

- Human UX layer remains in `apps/evm` and `apps/landing`
- Agent interface layer lives in `apps/agent-gateway`
- Capability metadata and schemas live in `agent/`
- Client-specific reconfiguration lives in `config/client.json` (generated from example)

## Local Setup

### 1) Install dependencies

```bash
yarn
```

### 2) Bootstrap client config (template mode)

```bash
node scripts/bootstrap-client.mjs --name "Example Protocol" --slug example-protocol --chains evm
```

This writes `config/client.json` (gitignored).

### 3) Configure env

- Copy values from:
  - `env.example`
  - `apps/agent-gateway/.env.example`
  - `apps/evm/.env.template` (if running the dApp)

### 4) Run the agent gateway

```bash
yarn workspace @venusprotocol/agent-gateway start
```

### 5) Optional: run the MCP server (stdio)

```bash
yarn workspace @venusprotocol/agent-gateway mcp
```

### 6) Run tests (agent gateway only)

```bash
yarn workspace @venusprotocol/agent-gateway test
```

## Staging Setup (Recommended)

1. Provision a dedicated service/runtime for `apps/agent-gateway`
2. Set `config/client.json` for the target customer
3. Inject env vars via secrets manager (not files)
4. Configure allowlists:
   - contract addresses
   - RPC URL prefixes
   - upstream REST paths
5. Keep delegated signing disabled unless explicitly required
6. Route `/agent/*` traffic to the gateway service
7. Keep the human dApp deploy path unchanged

## Environment Variables (Agent Gateway)

- `AGENT_GATEWAY_PORT`
- `AGENT_GATEWAY_HOST`
- `AGENT_PROTOCOL_API_BASE_URL`
- `AGENT_AUDIT_LOG_PATH`
- `AGENT_MAX_NOTIONAL_USD`
- `AGENT_MAX_GAS_LIMIT`
- `AGENT_MAX_SLIPPAGE_BPS`
- `AGENT_MAX_SESSION_NOTIONAL_USD`
- `AGENT_SESSION_TTL_SECONDS`
- `AGENT_READS_PER_MINUTE`
- `AGENT_WRITES_PER_MINUTE`
- `AGENT_DELEGATED_SIGNING_ENABLED`
- `AGENT_ALLOWLIST_CONTRACTS`
- `AGENT_ALLOWLIST_RPC_URL_PREFIXES`
- `AGENT_ALLOWLIST_REST_READ_PATHS`

## Operational Runbooks

### Deploy

1. Validate config and schemas:
   - `yarn workspace @venusprotocol/agent-gateway build`
2. Run tests:
   - `yarn workspace @venusprotocol/agent-gateway test`
3. Roll out gateway service with new env/config
4. Smoke test:
   - `GET /agent/manifest`
   - `GET /agent/capabilities`
   - `GET /agent/reads/get_agent_policy`
   - `POST /agent/actions/prepare_supply` (expected prepare-only response)

### Rotate Keys / Endpoints

1. Update RPC/provider keys in secret manager
2. Restart gateway with rotated env vars
3. Validate:
   - `GET /agent/reads/get_agent_policy`
   - `GET /agent/reads/list_pools`
4. Confirm audit logs remain writable

### Monitoring / Alerting

Monitor:
- request volume by capability
- 4xx/5xx rates
- guardrail rejection count
- rate-limit rejections
- upstream API failures (502)
- audit log write failures

Recommended alerts:
- sudden spike in write attempts
- repeated guardrail failures from same session/IP
- upstream API error rate > threshold
- audit log failures > 0

## Current Limitations / TODOs

- Write actions return prepare-only transaction intents with placeholder calldata (`data: "0x"`). Production deployment for transactable agent flows requires protocol-specific ABI encoding and simulation.
- The existing Venus-branded human UI is intentionally preserved to avoid breaking current product behavior. Full UI rebrand templating is a separate pass.
