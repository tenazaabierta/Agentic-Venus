import path from 'node:path';
import os from 'node:os';

/**
 * @param {{ overrides?: Partial<import('../src/config.mjs').AgentGatewayConfig> }} [options]
 * @returns {import('../src/config.mjs').AgentGatewayConfig}
 */
export const makeConfig = options => {
  const base = {
    host: '127.0.0.1',
    port: 4318,
    serviceName: 'protofire-agent-gateway',
    serviceVersion: '0.1.0-test',
    templateMode: true,
    protocol: {
      name: 'Test Protocol',
      slug: 'test-protocol',
      chains: ['evm'],
    },
    upstream: {
      apiBaseUrl: 'https://api.example.invalid',
    },
    signing: {
      defaultMode: 'human-controlled',
      delegatedSigningEnabled: false,
    },
    guardrails: {
      maxNotionalUsd: 5000,
      maxGasLimit: 1500000,
      maxSlippageBps: 300,
      maxSessionNotionalUsd: 10000,
      sessionTtlSeconds: 900,
      readsPerMinute: 1000,
      writesPerMinute: 1000,
      allowlistContracts: ['0x1111111111111111111111111111111111111111'],
      allowlistRpcUrlPrefixes: ['https://rpc.allowed/'],
      allowlistRestReadPaths: ['/pools'],
    },
    audit: {
      logPath: path.join(os.tmpdir(), `agent-gateway-audit-${Date.now()}-${Math.random()}.log`),
    },
  };

  return {
    ...base,
    ...(options?.overrides || {}),
    protocol: {
      ...base.protocol,
      ...(options?.overrides?.protocol || {}),
    },
    upstream: {
      ...base.upstream,
      ...(options?.overrides?.upstream || {}),
    },
    signing: {
      ...base.signing,
      ...(options?.overrides?.signing || {}),
    },
    guardrails: {
      ...base.guardrails,
      ...(options?.overrides?.guardrails || {}),
    },
    audit: {
      ...base.audit,
      ...(options?.overrides?.audit || {}),
    },
  };
};

export const validWritePayload = () => ({
  sessionId: 'session-123',
  chainId: 56,
  accountAddress: '0x2222222222222222222222222222222222222222',
  targetContract: '0x1111111111111111111111111111111111111111',
  underlyingTokenAddress: '0x3333333333333333333333333333333333333333',
  amount: '1.5',
  estimatedNotionalUsd: 100,
  gasLimit: 500000,
  maxSlippageBps: 100,
  rpcUrl: 'https://rpc.allowed/bsc',
  simulateOnly: true,
});
