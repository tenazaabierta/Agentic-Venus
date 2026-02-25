# Security

## Threat Model

### Assumption

Agents are treated as **untrusted by default**.

### Primary risks

- Malicious or buggy agent attempts unauthorized writes
- Agent exceeds allowed spend/notional/gas/slippage
- Agent targets unapproved contracts or RPC endpoints
- Agent spams endpoints (DoS / abuse)
- Unsafe delegated signing configuration
- Inconsistent inputs causing malformed transactions
- Missing audit trail for incident response

## Security Controls Implemented

## 1) Schema validation (reads and writes)

- Capability requests are validated against JSON Schemas in `agent/schemas/`
- Invalid inputs are rejected before handler execution
- Responses are also validated against schemas to prevent drift

## 2) Write guardrails (mandatory)

For implemented write capabilities (`prepare_supply`, `prepare_repay`):

- Contract allowlist enforcement
- RPC URL prefix allowlist enforcement
- Max notional USD cap
- Max gas limit cap
- Max slippage cap (when provided)
- Per-session notional cap
- Session TTL (expiring session ledger entries)
- Per-capability rate limiting

## 3) Signing model (safe default)

- Default mode: **human-controlled signing**
- Gateway returns **prepare-only** transaction intents
- Delegated signing is disabled by default (`AGENT_DELEGATED_SIGNING_ENABLED=false`)

## 4) Audit logging

- Structured JSONL logs for every capability invocation attempt
- Includes:
  - `requestId`
  - capability name/kind
  - validation outcome
  - guardrail checks (when present)
  - client IP
  - summarized input

## 5) Least-privilege endpoint design

- Agents are routed through a separate gateway (`apps/agent-gateway`)
- Human dApp remains isolated from agent trust boundary concerns
- Upstream REST proxy reads are path-allowlisted (e.g., `/pools`)

## Configuration Requirements for Production

Before production:

1. Replace placeholder contract allowlists with real protocol contracts
2. Restrict RPC URL prefixes to approved providers only
3. Tune caps per client risk policy
4. Store env vars in a secrets manager (no checked-in secrets)
5. Keep delegated signing disabled unless explicitly requested and reviewed
6. Add authn/authz in front of `/agent/*` (API keys, JWT, mTLS, or gateway policy)
7. Add transaction simulation and protocol-specific calldata encoding before any delegated execution

## Residual Risks / TODOs

- Placeholder calldata generation (`data: "0x"`) is not sufficient for transactable production execution
- No cryptographic attestation of agent identity is implemented yet
- No persistence-backed rate limiting/session storage (current implementation is in-memory)
- No SIEM/export integration for audit logs yet

## Incident Response (Minimum)

If suspicious activity is detected:

1. Disable gateway traffic at ingress or firewall
2. Rotate provider keys
3. Tighten caps/allowlists in env + `config/client.json`
4. Review JSONL audit logs for request IDs and capability patterns
5. Re-enable only after validation and smoke tests
