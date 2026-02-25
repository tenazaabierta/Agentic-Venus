import path from 'node:path';

import { readJsonFileIfExists } from './file-utils.mjs';
import { configDir } from './pathing.mjs';

/**
 * @param {string | undefined} value
 * @param {number} fallback
 * @returns {number}
 */
const toNumber = (value, fallback) => {
  if (!value) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

/**
 * @param {string | undefined} value
 * @param {boolean} fallback
 * @returns {boolean}
 */
const toBoolean = (value, fallback) => {
  if (!value) {
    return fallback;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  return fallback;
};

/**
 * @param {string | undefined} value
 * @param {string[]} fallback
 * @returns {string[]}
 */
const toList = (value, fallback) => {
  if (!value) {
    return fallback;
  }
  return value
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
};

/**
 * @returns {Promise<Record<string, unknown>>}
 */
const loadClientTemplateConfig = async () => {
  const clientConfigPath = path.join(configDir, 'client.json');
  const clientExamplePath = path.join(configDir, 'client.example.json');

  const exact = await readJsonFileIfExists(clientConfigPath);
  if (exact && typeof exact === 'object') {
    return /** @type {Record<string, unknown>} */ (exact);
  }

  const example = await readJsonFileIfExists(clientExamplePath);
  if (example && typeof example === 'object') {
    return /** @type {Record<string, unknown>} */ (example);
  }

  return {};
};

/**
 * @typedef {{
 *   host: string;
 *   port: number;
 *   serviceName: string;
 *   serviceVersion: string;
 *   templateMode: boolean;
 *   protocol: {
 *     name: string;
 *     slug: string;
 *     chains: string[];
 *   };
 *   upstream: {
 *     apiBaseUrl: string;
 *   };
 *   signing: {
 *     defaultMode: 'human-controlled';
 *     delegatedSigningEnabled: boolean;
 *   };
 *   guardrails: {
 *     maxNotionalUsd: number;
 *     maxGasLimit: number;
 *     maxSlippageBps: number;
 *     maxSessionNotionalUsd: number;
 *     sessionTtlSeconds: number;
 *     readsPerMinute: number;
 *     writesPerMinute: number;
 *     allowlistContracts: string[];
 *     allowlistRpcUrlPrefixes: string[];
 *     allowlistRestReadPaths: string[];
 *   };
 *   audit: {
 *     logPath: string;
 *   };
 * }} AgentGatewayConfig
 */

/**
 * @returns {Promise<AgentGatewayConfig>}
 */
export const loadConfig = async () => {
  const clientConfig = await loadClientTemplateConfig();
  const protocolConfig =
    clientConfig.protocol && typeof clientConfig.protocol === 'object'
      ? /** @type {Record<string, unknown>} */ (clientConfig.protocol)
      : {};
  const agentConfig =
    clientConfig.agent && typeof clientConfig.agent === 'object'
      ? /** @type {Record<string, unknown>} */ (clientConfig.agent)
      : {};

  const defaultApiBaseUrl =
    typeof agentConfig.apiBaseUrl === 'string'
      ? agentConfig.apiBaseUrl
      : 'https://api.example.invalid';

  const defaultContracts =
    Array.isArray(agentConfig.allowlistContracts) && agentConfig.allowlistContracts.every(v => typeof v === 'string')
      ? /** @type {string[]} */ (agentConfig.allowlistContracts)
      : [];

  const defaultRpcPrefixes =
    Array.isArray(agentConfig.allowlistRpcUrlPrefixes) &&
    agentConfig.allowlistRpcUrlPrefixes.every(v => typeof v === 'string')
      ? /** @type {string[]} */ (agentConfig.allowlistRpcUrlPrefixes)
      : ['https://'];

  const defaultRestPaths =
    Array.isArray(agentConfig.allowlistRestReadPaths) &&
    agentConfig.allowlistRestReadPaths.every(v => typeof v === 'string')
      ? /** @type {string[]} */ (agentConfig.allowlistRestReadPaths)
      : ['/pools'];

  return {
    host: process.env.AGENT_GATEWAY_HOST || '127.0.0.1',
    port: toNumber(process.env.AGENT_GATEWAY_PORT, 4318),
    serviceName: 'protofire-agent-gateway',
    serviceVersion: '0.1.0',
    templateMode: true,
    protocol: {
      name:
        typeof protocolConfig.name === 'string'
          ? protocolConfig.name
          : 'Client Protocol (Template Placeholder)',
      slug:
        typeof protocolConfig.slug === 'string' ? protocolConfig.slug : 'client-protocol',
      chains:
        Array.isArray(protocolConfig.chains) && protocolConfig.chains.every(v => typeof v === 'string')
          ? /** @type {string[]} */ (protocolConfig.chains)
          : ['evm'],
    },
    upstream: {
      apiBaseUrl: process.env.AGENT_PROTOCOL_API_BASE_URL || defaultApiBaseUrl,
    },
    signing: {
      defaultMode: 'human-controlled',
      delegatedSigningEnabled: toBoolean(process.env.AGENT_DELEGATED_SIGNING_ENABLED, false),
    },
    guardrails: {
      maxNotionalUsd: toNumber(
        process.env.AGENT_MAX_NOTIONAL_USD,
        typeof agentConfig.maxNotionalUsd === 'number' ? agentConfig.maxNotionalUsd : 5000,
      ),
      maxGasLimit: toNumber(
        process.env.AGENT_MAX_GAS_LIMIT,
        typeof agentConfig.maxGasLimit === 'number' ? agentConfig.maxGasLimit : 1500000,
      ),
      maxSlippageBps: toNumber(
        process.env.AGENT_MAX_SLIPPAGE_BPS,
        typeof agentConfig.maxSlippageBps === 'number' ? agentConfig.maxSlippageBps : 300,
      ),
      maxSessionNotionalUsd: toNumber(
        process.env.AGENT_MAX_SESSION_NOTIONAL_USD,
        typeof agentConfig.maxSessionNotionalUsd === 'number' ? agentConfig.maxSessionNotionalUsd : 10000,
      ),
      sessionTtlSeconds: toNumber(
        process.env.AGENT_SESSION_TTL_SECONDS,
        typeof agentConfig.sessionTtlSeconds === 'number' ? agentConfig.sessionTtlSeconds : 900,
      ),
      readsPerMinute: toNumber(
        process.env.AGENT_READS_PER_MINUTE,
        typeof agentConfig.readsPerMinute === 'number' ? agentConfig.readsPerMinute : 120,
      ),
      writesPerMinute: toNumber(
        process.env.AGENT_WRITES_PER_MINUTE,
        typeof agentConfig.writesPerMinute === 'number' ? agentConfig.writesPerMinute : 20,
      ),
      allowlistContracts: toList(process.env.AGENT_ALLOWLIST_CONTRACTS, defaultContracts).map(v =>
        v.toLowerCase(),
      ),
      allowlistRpcUrlPrefixes: toList(
        process.env.AGENT_ALLOWLIST_RPC_URL_PREFIXES,
        defaultRpcPrefixes,
      ),
      allowlistRestReadPaths: toList(process.env.AGENT_ALLOWLIST_REST_READ_PATHS, defaultRestPaths),
    },
    audit: {
      logPath: process.env.AGENT_AUDIT_LOG_PATH || '/tmp/agent-gateway-audit.log',
    },
  };
};
