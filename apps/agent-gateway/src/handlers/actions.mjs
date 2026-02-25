import { enforceWriteGuardrails } from '../guardrails.mjs';

/**
 * @param {{ config: import('../config.mjs').AgentGatewayConfig }} input
 */
export const createActionHandlers = input => {
  /**
   * @param {string} actionName
   * @param {string} methodName
   * @param {{
   *   requestId: string;
   *   payload: Record<string, unknown>;
   *   sessionLedger: import('../session-ledger.mjs').SessionLedger;
   * }} ctx
   */
  const prepareWrite = async (actionName, methodName, ctx) => {
    const guardrailResult = enforceWriteGuardrails({
      actionName,
      payload: ctx.payload,
      config: input.config,
      sessionLedger: ctx.sessionLedger,
    });

    const approvalId = `${ctx.requestId}:approval`;
    const expiresAt = new Date(Date.now() + input.config.guardrails.sessionTtlSeconds * 1000).toISOString();

    const txIntent = {
      chainId: /** @type {number} */ (ctx.payload.chainId),
      to: /** @type {string} */ (ctx.payload.targetContract),
      data: '0x',
      value: '0',
      executionMode: 'prepare-only',
      method: methodName,
      args: [
        ctx.payload.accountAddress,
        ctx.payload.underlyingTokenAddress ?? null,
        ctx.payload.amount,
      ],
      simulationStatus: 'not-run',
      notes: [
        'Template adapter generated a prepare-only intent.',
        'Replace placeholder calldata generation with protocol-specific ABI encoding before production delegated execution.',
        'Human approval/signing required by default.',
      ],
    };

    return {
      response: {
        ok: true,
        requestId: ctx.requestId,
        action: actionName,
        status: 'prepared',
        guardrailChecks: guardrailResult.checks,
        approval: {
          required: true,
          mode: input.config.signing.defaultMode,
          reason: 'Write actions are prepare-only by default; human approval/signing required.',
          approvalId,
          expiresAt,
        },
        txIntent,
      },
      guardrailChecks: guardrailResult.checks,
    };
  };

  return {
    /**
     * @param {{ requestId: string; payload: Record<string, unknown>; sessionLedger: import('../session-ledger.mjs').SessionLedger }} ctx
     */
    async prepare_supply(ctx) {
      return prepareWrite('prepare_supply', 'supply', ctx);
    },

    /**
     * @param {{ requestId: string; payload: Record<string, unknown>; sessionLedger: import('../session-ledger.mjs').SessionLedger }} ctx
     */
    async prepare_repay(ctx) {
      return prepareWrite('prepare_repay', 'repay', ctx);
    },
  };
};
