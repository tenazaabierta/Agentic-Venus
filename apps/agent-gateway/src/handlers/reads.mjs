/**
 * @param {{ config: import('../config.mjs').AgentGatewayConfig; manifestLoaded: boolean; capabilitiesLoaded: boolean }} input
 */
export const createReadHandlers = input => ({
  /**
   * @param {{ requestId: string }} _ctx
   */
  async health_check(_ctx) {
    return {
      ok: true,
      requestId: _ctx.requestId,
      read: 'health_check',
      data: {
        status: 'ok',
        service: input.config.serviceName,
        version: input.config.serviceVersion,
        time: new Date().toISOString(),
        templateMode: input.config.templateMode,
        manifestLoaded: input.manifestLoaded,
        capabilitiesLoaded: input.capabilitiesLoaded,
      },
    };
  },

  /**
   * @param {{ requestId: string }} ctx
   */
  async get_agent_policy(ctx) {
    return {
      ok: true,
      requestId: ctx.requestId,
      read: 'get_agent_policy',
      data: {
        signing: {
          defaultMode: input.config.signing.defaultMode,
          delegatedSigningEnabled: input.config.signing.delegatedSigningEnabled,
        },
        limits: {
          maxNotionalUsd: input.config.guardrails.maxNotionalUsd,
          maxGasLimit: input.config.guardrails.maxGasLimit,
          maxSlippageBps: input.config.guardrails.maxSlippageBps,
          maxSessionNotionalUsd: input.config.guardrails.maxSessionNotionalUsd,
        },
        session: {
          ttlSeconds: input.config.guardrails.sessionTtlSeconds,
          requireSessionId: true,
        },
        allowlists: {
          contracts: input.config.guardrails.allowlistContracts,
          rpcUrlPrefixes: input.config.guardrails.allowlistRpcUrlPrefixes,
          restReadPaths: input.config.guardrails.allowlistRestReadPaths,
        },
        rateLimits: {
          readsPerMinute: input.config.guardrails.readsPerMinute,
          writesPerMinute: input.config.guardrails.writesPerMinute,
        },
        upstream: {
          apiBaseUrl: input.config.upstream.apiBaseUrl,
        },
      },
    };
  },

  /**
   * @param {{
   *   requestId: string;
   *   input: Record<string, unknown>;
   *   protocolApiClient: ReturnType<import('../protocol-api.mjs').createProtocolApiClient>;
 * }} ctx
  */
  async list_pools(ctx) {
    const upstream = await ctx.protocolApiClient.get({
      path: '/pools',
      params: ctx.input,
    });

    return {
      ok: true,
      requestId: ctx.requestId,
      read: 'list_pools',
      source: {
        type: 'rest-proxy',
        endpoint: '/pools',
        upstreamStatus: upstream.upstreamStatus,
      },
      data: {
        fetchedAt: new Date().toISOString(),
        payload: upstream.payload,
      },
    };
  },
});
