# Recon Report (Phase 0)

## Top-Level Directories and Stack Detection

### Top-level directories/files
- `apps/`
- `packages/`
- `configs/`
- `deployments/`
- `.github/`
- `Dockerfile`, `Dockerfile.local`, `docker-compose.yaml`
- `package.json`, `yarn.lock`, `turbo.json`

### Stack detection
- Monorepo: Yarn v1 workspaces + Turborepo (`turbo`)
- Frontend apps: React 19 + Vite + TypeScript
- UI/state/data: MUI, Tailwind, React Query, Wagmi, Viem, Zod
- Protocol integrations: on-chain contract calls (Venus contracts), subgraphs (The Graph / NodeReal), external Venus REST API (`api.venus.io`)
- Shared packages: `@venusprotocol/chains`, `@venusprotocol/ui`
- Testing: Vitest + Testing Library
- Lint/format: Biome + Stylelint
- CI/CD: GitHub Actions (checks/tests + release pipeline)
- Packaging/deploy: Docker/Nginx + IPFS pinning + Cloudflare DNSLink

## Architecture Overview

### High-level system
1. `apps/evm` (main dApp)
   - Human-facing Venus protocol interface
   - Reads protocol state via:
     - Venus REST API (`config.apiUrl`, defaults to `https://api.venus.io`)
     - Governance subgraphs (The Graph / NodeReal)
     - Chain RPCs from `@venusprotocol/chains`
   - Executes protocol actions via wallet-connected on-chain transactions (Wagmi/Viem + contract wrappers)
2. `apps/landing`
   - Marketing / landing experience
3. `packages/chains`
   - Chain metadata, RPC URL generation, token/vToken manifests, chain config
4. `packages/ui`
   - Shared UI components/assets
5. `configs/*`
   - Shared lint/style/type config packages

### Current architecture pattern (important for agent layer design)
- There is **no first-party backend service in this repo** for the dApp core flow.
- The dApp is mostly a browser client that orchestrates:
  - external REST reads,
  - subgraph reads,
  - direct RPC reads,
  - wallet-signed transactions.
- This means the agent wrapper should be introduced as a **new dedicated gateway service** (separate from human UI) to avoid coupling agent trust boundaries to the frontend code.

## Core User Journeys and Protocol Actions (Mapped from Routes + Client Mutations)

### Main UX routes (human-facing)
- Lending / markets / pools:
  - `/isolated-pools`
  - `/pool/:poolComptrollerAddress`
  - `/pool/:poolComptrollerAddress/market/:vTokenAddress`
- Account:
  - `/account`
  - `/port`
- Swap:
  - `/swap`
- Stablecoin/VAI:
  - `/vai`
- Vaults:
  - `/vaults`
- Governance:
  - `/governance`
  - `/governance/proposal/:proposalId`
  - proposal creation wizard routes
  - voter leaderboard / voter detail routes
- Bridge:
  - `/bridge`
- Prime:
  - `/prime-calculator`

### Core WRITE actions (on-chain/state changing) present in client mutation layer
The `apps/evm/src/clients/api/index.ts` export surface indicates these agent-relevant write capabilities exist in the product:

- Lending / collateral:
  - `useSupply`
  - `useWithdraw`
  - `useBorrow`
  - `useRepay`
  - `useEnterMarket`
  - `useExitMarket`
  - `useRepayWithCollateral`
  - `useImportSupplyPosition`
  - `useOpenLeveragedPosition`
  - `useSetEModeGroup`
- Token approvals / swaps:
  - `useApproveToken`
  - `useSwapTokens`
  - `useSwapTokensAndSupply`
  - `useSwapTokensAndRepay`
- Rewards / Prime:
  - `useClaimRewards`
  - `useClaimPrimeToken`
- VAI:
  - `useMintVai`
  - `useRepayVai`
  - `useStakeInVaiVault`
  - `useWithdrawFromVaiVault`
- XVS / Vaults:
  - `useStakeInXvsVault`
  - `useStakeInVault`
  - `useRequestWithdrawalFromXvsVault`
  - `useExecuteWithdrawalFromXvsVault`
- Governance:
  - `useVote`
  - `useCreateProposal`
  - `useQueueProposal`
  - `useExecuteProposal`
  - `useCancelProposal`
  - `useSetVoteDelegate`
  - `useUpdatePoolDelegateStatus`
- Bridge:
  - `useBridgeXvs`

### Core READ actions (query/state reads) present in client query layer
Representative read capabilities found in the exported query surface include:

- Pools / markets:
  - `useGetPools`, `useGetPool`, `useGetAsset`
  - `getVTokenBalance`, `getVTokenBalances`
  - `getVTokenUtilizationRate`, `getVTokenInterestRateModel`
  - `getVTokenApySimulations`, `getMarketHistory`
- Account / token balances:
  - `getAllowance`, `getBalanceOf`, `getTokenBalances`
  - `getImportablePositions`
  - `getPendingRewards`
- Pricing / swap:
  - `getTokenUsdPrice`
  - `getPancakeSwapPairs`
  - `getSwapQuote`
- Governance:
  - `getProposals`, `getProposal`, `getProposalState`, `getProposalEta`
  - `getVoteReceipt`, `getVoters`, `getVoterDetails`, `getVoterHistory`, `getVoteSummary`
  - `getCurrentVotes`, `getProposalThreshold`, `getProposalMinQuorumVotes`
- Vaults / Prime / VAI:
  - `useGetVaults`, `getVaiVaultUserInfo`, `getVaiVaultPaused`, `getVaiTreasuryPercentage`
  - `getXvsVault*` family
  - `getPrimeToken`, `getPrimeStatus`, `getPrimeDistributionForMarket`, `useGetPrimeEstimation`
- Bridge / misc:
  - `getXvsBridgeFeeEstimation`, `getXvsBridgeStatus`, `getXvsBridgeMintStatus`
  - `getBlockNumber`, `getPaymasterInfo`, `getAddressDomainName`, `getLatestAppVersion`

## Current Endpoints and External Surfaces

### Human-facing app endpoints (frontend routes)
- See route list above; route definitions are in `apps/evm/src/constants/routing.ts`.

### External REST API consumed by the dApp (`config.apiUrl`)
Base URL defaults:
- testnet: `http://localhost:3001`
- mainnet: `https://api.venus.io`
- mainnet-preview: `https://api-preview.venus.io`

Observed REST endpoints consumed by the frontend (from `restService` callers):
- `GET /pools`
- `GET /price`
- `GET /find-swap`
- `GET /web3-domain-name`
- `GET /governance/voters`
- `GET /governance/proposals/votes`
- `GET /protocol-reserve/destination-amounts`

### Subgraph endpoints (governance)
- Dynamically generated via The Graph and NodeReal using API keys:
  - The Graph gateway URLs (multiple chains)
  - NodeReal graph query URL for opBNB governance

### RPC endpoints
- Generated via `@venusprotocol/chains` with:
  - `VITE_NODE_REAL_API_KEY`
  - `VITE_ALCHEMY_API_KEY`
- Multi-chain support includes BSC, opBNB, Ethereum, Arbitrum, zkSync, Optimism, Base, Unichain (mainnet + some testnets)

### Other external services surfaced in config
- Sentry
- PostHog
- ZyFi
- Biconomy
- Safe API

## Config and Environment Usage

### Existing env templates
- `apps/evm/.env.template`
- `apps/landing/.env.template`
- `packages/chains/.env.template`

### Sensitive envs (already env-based, not hardcoded secrets)
- API keys: Alchemy, NodeReal, The Graph, PostHog, ZyFi, Biconomy, Safe
- Sentry DSN

### Client-specific identifiers / URLs currently hardcoded
- `api.venus.io`, `api-preview.venus.io`
- Venus-specific hostnames and release infra in GitHub Actions (`app-ipfs.venus.io`)
- Venus namespace/package naming and branding throughout repo structure/content

## CI / Build / Infra Recon

### CI
- `ci.yaml`: installs dependencies, typecheck, lint, tests with coverage
- `cd.yaml`: release workflow with changesets + build + IPFS pinning + Cloudflare DNSLink updates

### Build/deploy characteristics
- Docker-based dev/prod builds exist
- Production artifact built from `apps/evm`
- Release pipeline tightly coupled to Venus operational infrastructure and secrets

## Biggest Risks / Tech Debt (for Agent-Ready Refactor)

1. No backend trust boundary for agent traffic
- Current architecture is browser-first. Agents need a dedicated server-side policy enforcement layer with validation, authn/authz, rate limits, and audit logs.

2. No centralized guardrails for write actions
- Existing write actions are frontend wallet-driven hooks. There is no reusable server-side enforcement for allowlists, notional/spend caps, gas caps, slippage caps, or per-session limits.

3. Client-specific branding and infrastructure coupling
- Repo contains Venus-specific names, URLs, IPFS hostname, and release pipeline details that must be parameterized for template mode.

4. Deterministic build gaps
- Docker/local scripts use `npm install` / `yarn` without strict lockfile enforcement flags in some paths; postinstall generation increases setup sensitivity.

5. Secret handling is env-based but operationally scattered
- Good baseline (templates exist), but secrets are spread across app/build/CI contexts and need a consolidated template + runbook for new-client handoff.

6. No agent-readable interface layer today
- No manifest, capability taxonomy, machine-readable schemas, OpenAPI, or MCP tool descriptors currently exist.

7. Write execution logic is UI-hook centric
- Reuse by agents requires extracting or wrapping protocol actions into backend-safe modules that can prepare transactions without depending on React/wallet UI context.

## Recommended Direction for Phase 1+

- Add a standalone `apps/agent-gateway` (or `services/agent-gateway`) service to preserve current frontend behavior.
- Default to **human-controlled signing**: agent gateway prepares unsigned tx intents and enforces policy guardrails.
- Define a versioned capability model (`agent/capabilities.json`) and JSON Schemas for both reads and writes.
- Provide `agent/manifest.json`, `openapi.yaml`, and (optional) MCP server using the same schemas.
- Introduce a template config layer (`config/client.example.json` + `env.example`) and document all client-specific replacement points.
