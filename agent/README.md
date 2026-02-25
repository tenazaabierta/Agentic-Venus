# Agent Interface (v1)

This repository includes an agent-ready interface layer that is intentionally separated from the human dApp UI.

## What agents should use first

1. `GET /agent/manifest`
2. `GET /agent/capabilities`
3. `GET /agent/reads/get_agent_policy`
4. Then call read/write capabilities via `/agent/reads/*` and `/agent/actions/*`

## Safety model (default)

- Write actions are **prepare-only**
- Human approval/signing is required by default
- Writes are validated against JSON Schemas
- Guardrails enforce allowlists, caps, rate limits, and session limits
- Every agent request is audit-logged (JSONL)

## Implemented capabilities (v1)

### Reads
- `health_check`
- `get_agent_policy`
- `list_pools`

### Writes (prepare-only)
- `prepare_supply`
- `prepare_repay`

## HTTP examples

### Get manifest

```bash
curl -s http://127.0.0.1:4318/agent/manifest
```

### Get capability catalog

```bash
curl -s http://127.0.0.1:4318/agent/capabilities
```

### Read current policy/guardrails

```bash
curl -s http://127.0.0.1:4318/agent/reads/get_agent_policy
```

### Read pools (proxy to allowlisted upstream `/pools`)

```bash
curl -s "http://127.0.0.1:4318/agent/reads/list_pools?limit=10"
```

### Prepare supply transaction (human-signing default)

```bash
curl -s -X POST http://127.0.0.1:4318/agent/actions/prepare_supply \
  -H 'Content-Type: application/json' \
  -d '{
    "sessionId":"session-001",
    "chainId":56,
    "accountAddress":"0x2222222222222222222222222222222222222222",
    "targetContract":"0x1111111111111111111111111111111111111111",
    "underlyingTokenAddress":"0x3333333333333333333333333333333333333333",
    "amount":"1.5",
    "estimatedNotionalUsd":100,
    "gasLimit":500000,
    "maxSlippageBps":100,
    "rpcUrl":"https://rpc.allowed/bsc",
    "simulateOnly":true
  }'
```

### Prepare repay transaction

```bash
curl -s -X POST http://127.0.0.1:4318/agent/actions/prepare_repay \
  -H 'Content-Type: application/json' \
  -d @examples/prepare-repay-request.json
```

## MCP server (optional)

A minimal stdio MCP server is included and uses the same capability catalog + validation pipeline:

```bash
yarn workspace @venusprotocol/agent-gateway mcp
```

Supported JSON-RPC methods in the lightweight implementation:
- `initialize`
- `tools/list`
- `tools/call`

## Versioning rules

- Capability names are stable `snake_case`
- HTTP surface is versioned as `v1`
- Schemas are versioned by file path and referenced from `agent/capabilities.json`
- Changes that alter request/response shapes should increment capability or manifest version

## TODOs before delegated signing (if a target client asks for it)

- Protocol-specific calldata encoding (replace placeholder `0x` data)
- Transaction simulation and revert classification
- Policy-backed delegated signer with per-session spend caps
- Key custody/HSM or wallet session integration (e.g., Coinbase Agentic Wallet if requested)
