import { AgentError } from './errors.mjs';

/**
 * @param {{ name: string; passed: boolean; message: string; limit?: unknown; observed?: unknown }} input
 */
const check = input => input;

/**
 * @param {{
 *   actionName: string;
 *   payload: Record<string, unknown>;
 *   config: import('./config.mjs').AgentGatewayConfig;
 *   sessionLedger: import('./session-ledger.mjs').SessionLedger;
 *   now?: number;
 * }} input
 */
export const enforceWriteGuardrails = input => {
  const { payload, config } = input;
  const checks = [];

  const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : '';
  if (!sessionId) {
    throw new AgentError({
      status: 400,
      code: 'MISSING_SESSION_ID',
      message: 'sessionId is required for write actions',
    });
  }
  checks.push(check({ name: 'session_id_present', passed: true, message: 'sessionId provided' }));

  const contract = typeof payload.targetContract === 'string' ? payload.targetContract.toLowerCase() : '';
  const contractAllowed = config.guardrails.allowlistContracts.length === 0
    ? false
    : config.guardrails.allowlistContracts.includes(contract);
  checks.push(
    check({
      name: 'allowlisted_contract',
      passed: contractAllowed,
      message: contractAllowed ? 'Contract is allowlisted' : 'Contract is not allowlisted',
      observed: contract,
      limit: config.guardrails.allowlistContracts,
    }),
  );
  if (!contractAllowed) {
    throw new AgentError({
      status: 403,
      code: 'CONTRACT_NOT_ALLOWLISTED',
      message: 'Requested contract is not in the allowlist',
      details: {
        contract,
      },
    });
  }

  const rpcUrl = typeof payload.rpcUrl === 'string' ? payload.rpcUrl : '';
  const rpcAllowed = config.guardrails.allowlistRpcUrlPrefixes.some(prefix => rpcUrl.startsWith(prefix));
  checks.push(
    check({
      name: 'allowlisted_rpc_url',
      passed: rpcAllowed,
      message: rpcAllowed ? 'RPC URL prefix is allowlisted' : 'RPC URL prefix is not allowlisted',
      observed: rpcUrl,
      limit: config.guardrails.allowlistRpcUrlPrefixes,
    }),
  );
  if (!rpcAllowed) {
    throw new AgentError({
      status: 403,
      code: 'RPC_URL_NOT_ALLOWLISTED',
      message: 'Requested RPC URL is not allowed',
      details: {
        rpcUrl,
      },
    });
  }

  const estimatedNotionalUsd =
    typeof payload.estimatedNotionalUsd === 'number' ? payload.estimatedNotionalUsd : NaN;
  const withinNotional = Number.isFinite(estimatedNotionalUsd)
    && estimatedNotionalUsd <= config.guardrails.maxNotionalUsd;
  checks.push(
    check({
      name: 'max_notional_usd',
      passed: withinNotional,
      message: withinNotional ? 'Within max notional cap' : 'Exceeds max notional cap',
      limit: config.guardrails.maxNotionalUsd,
      observed: estimatedNotionalUsd,
    }),
  );
  if (!withinNotional) {
    throw new AgentError({
      status: 403,
      code: 'MAX_NOTIONAL_EXCEEDED',
      message: 'Requested notional exceeds configured cap',
      details: {
        limit: config.guardrails.maxNotionalUsd,
        observed: estimatedNotionalUsd,
      },
    });
  }

  const gasLimit = typeof payload.gasLimit === 'number' ? payload.gasLimit : NaN;
  const withinGas = Number.isFinite(gasLimit) && gasLimit <= config.guardrails.maxGasLimit;
  checks.push(
    check({
      name: 'max_gas_limit',
      passed: withinGas,
      message: withinGas ? 'Within max gas limit' : 'Exceeds max gas limit',
      limit: config.guardrails.maxGasLimit,
      observed: gasLimit,
    }),
  );
  if (!withinGas) {
    throw new AgentError({
      status: 403,
      code: 'MAX_GAS_LIMIT_EXCEEDED',
      message: 'Requested gas limit exceeds configured cap',
      details: {
        limit: config.guardrails.maxGasLimit,
        observed: gasLimit,
      },
    });
  }

  const slippageBps =
    typeof payload.maxSlippageBps === 'number' ? payload.maxSlippageBps : undefined;
  if (typeof slippageBps === 'number') {
    const withinSlippage = slippageBps <= config.guardrails.maxSlippageBps;
    checks.push(
      check({
        name: 'max_slippage_bps',
        passed: withinSlippage,
        message: withinSlippage ? 'Within slippage cap' : 'Exceeds slippage cap',
        limit: config.guardrails.maxSlippageBps,
        observed: slippageBps,
      }),
    );
    if (!withinSlippage) {
      throw new AgentError({
        status: 403,
        code: 'MAX_SLIPPAGE_EXCEEDED',
        message: 'Requested slippage exceeds configured cap',
        details: {
          limit: config.guardrails.maxSlippageBps,
          observed: slippageBps,
        },
      });
    }
  }

  const session = input.sessionLedger.recordSpend({
    sessionId,
    ttlSeconds: config.guardrails.sessionTtlSeconds,
    amountUsd: estimatedNotionalUsd,
    maxSessionNotionalUsd: config.guardrails.maxSessionNotionalUsd,
    now: input.now,
  });
  checks.push(
    check({
      name: 'session_notional_cap',
      passed: true,
      message: 'Within session notional cap',
      limit: config.guardrails.maxSessionNotionalUsd,
      observed: session.totalNotionalUsd,
    }),
  );

  return {
    checks,
    session,
  };
};
