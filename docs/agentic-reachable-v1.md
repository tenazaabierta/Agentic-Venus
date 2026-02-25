# Agentic Reachability v1

## Scope implemented

- Agent tool surface (read-only):
  - `GET /api/agent/tools/capabilities`
  - `GET /api/agent/tools/health`
  - `GET /api/agent/tools/lybi-price-snapshot`
- Machine auth via `Authorization: Bearer <AGENT_API_KEY>`
- Optional identity/trace headers:
  - `x-agent-id`
  - `x-request-id`
  - `x-agent-scopes`
- No-store responses for agent calls.

## Security hardening included

- `admin/bootstrap` disabled by default in production unless `ADMIN_BOOTSTRAP_ENABLED=1`.
- `api/debug/*` blocked in production unless `DEBUG_API_ENABLED=1`.
- `api/cron/*` GET method blocked in production unless `CRON_ALLOW_GET=1`.

## Known next steps (v2)

1. Replace static API key with short-lived signed agent tokens.
2. Enforce scopes via signed claims (not request headers).
3. Add append-only audit sink for agent actions.
4. Introduce idempotency keys for write tools.
5. Add policy decision point for high-risk operations.
