# Client Adaptation Checklist

Use this checklist when adapting the template for a new protocol/client.

## 1) Protocol identity / branding

- Update `config/client.json` (generate from `config/client.example.json`)
- Set:
  - `protocol.name`
  - `protocol.slug`
  - `protocol.chains`
  - `branding.*`

## 2) Upstream data sources

- Set `agent.apiBaseUrl` (or `AGENT_PROTOCOL_API_BASE_URL`)
- Confirm supported upstream read paths
- Update `AGENT_ALLOWLIST_REST_READ_PATHS`

## 3) Contract + chain configuration

- Populate real protocol contract addresses in:
  - `config/client.json` -> `agent.allowlistContracts`
  - and/or `AGENT_ALLOWLIST_CONTRACTS`
- Restrict RPC providers via `AGENT_ALLOWLIST_RPC_URL_PREFIXES`
- Confirm chain IDs and network assumptions for each capability

## 4) Capability mapping

- Review `agent/capabilities.json`
- Mark planned capabilities as implemented only after:
  - request/response schemas exist
  - handlers are added in `apps/agent-gateway/src/handlers/*`
  - tests are added
- Add protocol-specific ABI calldata encoding for write actions

## 5) Guardrails policy

- Tune:
  - `maxNotionalUsd`
  - `maxGasLimit`
  - `maxSlippageBps`
  - `maxSessionNotionalUsd`
  - `sessionTtlSeconds`
  - read/write RPM
- Review human approval requirements
- Keep delegated signing disabled unless contractually requested

## 6) Security / operations

- Configure secrets manager (no secrets in repo)
- Set audit log path and shipping/retention
- Add API auth for `/agent/*`
- Define monitoring + alerts for guardrail/rate-limit failures

## 7) Docs / discovery artifacts

- Update `agent/manifest.json` protocol metadata
- Update `agent/README.md` examples with real addresses/endpoints
- Update `openapi.yaml` server URLs
- Re-run `yarn workspace @venusprotocol/agent-gateway build`

## 8) Validation before handoff

- `yarn workspace @venusprotocol/agent-gateway test`
- `yarn workspace @venusprotocol/agent-gateway build`
- Smoke test:
  - `/agent/manifest`
  - `/agent/capabilities`
  - 2 reads
  - 2 write prepare actions
- Confirm audit logs are written
