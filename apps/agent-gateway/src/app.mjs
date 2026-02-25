import { randomUUID } from 'node:crypto';

import { loadCapabilities, findCapability } from './capabilities.mjs';
import { AuditLogger } from './audit-log.mjs';
import { loadConfig } from './config.mjs';
import { AgentError, normalizeAgentError } from './errors.mjs';
import { normalizeAgentPath } from './http-utils.mjs';
import { loadOrCreateManifest } from './manifest.mjs';
import { InMemoryRateLimiter } from './rate-limiter.mjs';
import { SchemaRegistry } from './schema-registry.mjs';
import { coerceInputBySchema, validateAgainstSchema } from './schema-validator.mjs';
import { SessionLedger } from './session-ledger.mjs';
import { createProtocolApiClient } from './protocol-api.mjs';
import { createReadHandlers } from './handlers/reads.mjs';
import { createActionHandlers } from './handlers/actions.mjs';

/**
 * @typedef {{
 *   config: import('./config.mjs').AgentGatewayConfig;
 *   capabilitiesCatalog: { version: string; capabilities: Array<Record<string, unknown>> };
 *   manifest: Record<string, unknown>;
 *   manifestLoadedFromDisk: boolean;
 *   schemaRegistry: import('./schema-registry.mjs').SchemaRegistry;
 *   auditLogger: import('./audit-log.mjs').AuditLogger;
 *   rateLimiter: import('./rate-limiter.mjs').InMemoryRateLimiter;
 *   sessionLedger: import('./session-ledger.mjs').SessionLedger;
 *   protocolApiClient: ReturnType<import('./protocol-api.mjs').createProtocolApiClient>;
 *   readHandlers: ReturnType<typeof createReadHandlers>;
 *   actionHandlers: ReturnType<typeof createActionHandlers>;
 * }} AgentRuntime
 */

/**
 * @param {{ fetchImpl?: typeof fetch; configOverride?: import('./config.mjs').AgentGatewayConfig }} [options]
 * @returns {Promise<AgentRuntime>}
 */
export const createRuntime = async options => {
  const config = options?.configOverride ?? (await loadConfig());
  const capabilitiesCatalog = await loadCapabilities();
  const manifestInfo = await loadOrCreateManifest({
    config,
    capabilitiesCatalog,
  });
  const schemaRegistry = new SchemaRegistry();
  const auditLogger = new AuditLogger({ logPath: config.audit.logPath });
  const rateLimiter = new InMemoryRateLimiter();
  const sessionLedger = new SessionLedger();
  const protocolApiClient = createProtocolApiClient({
    apiBaseUrl: config.upstream.apiBaseUrl,
    allowlistedPaths: config.guardrails.allowlistRestReadPaths,
    fetchImpl: options?.fetchImpl,
  });

  const readHandlers = createReadHandlers({
    config,
    manifestLoaded: manifestInfo.loadedFromDisk,
    capabilitiesLoaded: true,
  });
  const actionHandlers = createActionHandlers({ config });

  return {
    config,
    capabilitiesCatalog,
    manifest: manifestInfo.manifest,
    manifestLoadedFromDisk: manifestInfo.loadedFromDisk,
    schemaRegistry,
    auditLogger,
    rateLimiter,
    sessionLedger,
    protocolApiClient,
    readHandlers,
    actionHandlers,
  };
};

/**
 * @param {string | string[] | undefined} headerValue
 */
const headerString = headerValue =>
  Array.isArray(headerValue) ? headerValue[0] : headerValue;

/**
 * @param {AgentRuntime} runtime
 * @param {{
 *   kind: 'read' | 'write';
 *   name: string;
 *   input: Record<string, unknown>;
 *   requestId?: string;
 *   clientIp?: string;
 * }} invocation
 */
export const invokeCapability = async (runtime, invocation) => {
  const requestId = invocation.requestId || randomUUID();
  const capability = findCapability(runtime.capabilitiesCatalog, invocation.name);

  if (!capability) {
    throw new AgentError({
      status: 404,
      code: 'CAPABILITY_NOT_FOUND',
      message: `Capability not found: ${invocation.name}`,
    });
  }

  if (capability.kind !== invocation.kind) {
    throw new AgentError({
      status: 400,
      code: 'CAPABILITY_KIND_MISMATCH',
      message: `Capability ${invocation.name} is not a ${invocation.kind}`,
    });
  }

  if (capability.status !== 'implemented') {
    throw new AgentError({
      status: 501,
      code: 'CAPABILITY_NOT_IMPLEMENTED',
      message: `Capability ${invocation.name} is planned but not implemented`,
    });
  }

  if (typeof capability.inputSchema !== 'string' || typeof capability.outputSchema !== 'string') {
    throw new AgentError({
      status: 500,
      code: 'CAPABILITY_SCHEMA_MISSING',
      message: `Capability ${invocation.name} is missing schema references`,
    });
  }

  const inputSchema = await runtime.schemaRegistry.get(capability.inputSchema);
  const coercedInput = /** @type {Record<string, unknown>} */ (coerceInputBySchema(inputSchema, invocation.input));
  const requestValidation = validateAgainstSchema(inputSchema, coercedInput);

  if (!requestValidation.valid) {
    throw new AgentError({
      status: 400,
      code: 'SCHEMA_VALIDATION_FAILED',
      message: 'Request payload failed schema validation',
      details: requestValidation.errors,
    });
  }

  const rateLimitSubject = invocation.clientIp || (typeof coercedInput.sessionId === 'string' ? coercedInput.sessionId : 'anonymous');
  if (invocation.kind === 'read') {
    runtime.rateLimiter.check({
      key: `read:${invocation.name}:${rateLimitSubject}`,
      limit: runtime.config.guardrails.readsPerMinute,
    });
  } else {
    runtime.rateLimiter.check({
      key: `write:${invocation.name}:${rateLimitSubject}`,
      limit: runtime.config.guardrails.writesPerMinute,
    });
  }

  let responsePayload;
  let guardrailChecks = undefined;
  let validationOutcome = 'passed';

  try {
    if (invocation.kind === 'read') {
      const handler = runtime.readHandlers[invocation.name];
      if (typeof handler !== 'function') {
        throw new AgentError({
          status: 501,
          code: 'HANDLER_NOT_IMPLEMENTED',
          message: `Read handler not implemented: ${invocation.name}`,
        });
      }
      responsePayload = await handler({
        requestId,
        input: coercedInput,
        protocolApiClient: runtime.protocolApiClient,
      });
    } else {
      const handler = runtime.actionHandlers[invocation.name];
      if (typeof handler !== 'function') {
        throw new AgentError({
          status: 501,
          code: 'HANDLER_NOT_IMPLEMENTED',
          message: `Action handler not implemented: ${invocation.name}`,
        });
      }
      const actionResult = await handler({
        requestId,
        payload: coercedInput,
        sessionLedger: runtime.sessionLedger,
      });
      responsePayload = actionResult.response;
      guardrailChecks = actionResult.guardrailChecks;
    }
  } catch (error) {
    validationOutcome = error instanceof AgentError ? 'failed' : 'error';
    throw error;
  } finally {
    await runtime.auditLogger.write({
      requestId,
      capabilityName: invocation.name,
      capabilityKind: invocation.kind,
      validationOutcome,
      guardrailChecks,
      clientIp: invocation.clientIp,
      inputSummary: summarizeInput(coercedInput),
    }).catch(() => undefined);
  }

  if (invocation.kind === 'write' && responsePayload && typeof responsePayload === 'object' && !Array.isArray(responsePayload)) {
    responsePayload.audit = {
      logged: true,
      logPath: runtime.config.audit.logPath,
    };
  }

  const outputSchema = await runtime.schemaRegistry.get(capability.outputSchema);
  const responseValidation = validateAgainstSchema(outputSchema, responsePayload);
  if (!responseValidation.valid) {
    throw new AgentError({
      status: 500,
      code: 'RESPONSE_SCHEMA_VALIDATION_FAILED',
      message: 'Handler response failed schema validation',
      details: responseValidation.errors,
    });
  }

  return responsePayload;
};

/**
 * @param {Record<string, unknown>} input
 */
const summarizeInput = input => {
  /** @type {Record<string, unknown>} */
  const summary = {};
  for (const [key, value] of Object.entries(input)) {
    if (key.toLowerCase().includes('address') || key.toLowerCase().includes('contract')) {
      summary[key] = value;
      continue;
    }
    if (typeof value === 'string' && value.length > 80) {
      summary[key] = `${value.slice(0, 80)}...`;
      continue;
    }
    if (typeof value === 'object' && value !== null) {
      summary[key] = '[object]';
      continue;
    }
    summary[key] = value;
  }
  return summary;
};

/**
 * @param {AgentRuntime} runtime
 * @param {{
 *   method: string;
 *   pathname: string;
 *   query?: Record<string, unknown>;
 *   body?: Record<string, unknown>;
 *   headers?: import('node:http').IncomingHttpHeaders;
 *   clientIp?: string;
 * }} req
 */
export const handleRequest = async (runtime, req) => {
  const requestId = headerString(req.headers?.['x-request-id']) || randomUUID();
  const pathname = normalizeAgentPath(req.pathname);

  if (req.method === 'GET' && pathname === '/agent/manifest') {
    return { status: 200, payload: runtime.manifest, requestId };
  }

  if (req.method === 'GET' && pathname === '/agent/capabilities') {
    return { status: 200, payload: runtime.capabilitiesCatalog, requestId };
  }

  if (req.method === 'GET' && pathname.startsWith('/agent/reads/')) {
    const name = pathname.slice('/agent/reads/'.length);
    const payload = await invokeCapability(runtime, {
      kind: 'read',
      name,
      input: req.query || {},
      requestId,
      clientIp: req.clientIp,
    });
    return { status: 200, payload, requestId };
  }

  if (req.method === 'POST' && pathname.startsWith('/agent/actions/')) {
    const name = pathname.slice('/agent/actions/'.length);
    const payload = await invokeCapability(runtime, {
      kind: 'write',
      name,
      input: req.body || {},
      requestId,
      clientIp: req.clientIp,
    });
    return { status: 200, payload, requestId };
  }

  throw new AgentError({
    status: 404,
    code: 'ROUTE_NOT_FOUND',
    message: `Route not found: ${req.method} ${pathname}`,
  });
};

/**
 * @param {AgentRuntime} runtime
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{ readJsonBody: (req: import('node:http').IncomingMessage) => Promise<Record<string, unknown>>; sendJson: (res: import('node:http').ServerResponse, status: number, payload: unknown) => void; getQueryObject: (url: URL) => Record<string, unknown>; getClientIp: (req: import('node:http').IncomingMessage) => string; }} httpTools
 */
export const handleNodeHttp = async (runtime, req, res, httpTools) => {
  const method = req.method || 'GET';
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  try {
    const body = method === 'POST' ? await httpTools.readJsonBody(req) : undefined;
    const result = await handleRequest(runtime, {
      method,
      pathname: url.pathname,
      query: httpTools.getQueryObject(url),
      body,
      headers: req.headers,
      clientIp: httpTools.getClientIp(req),
    });

    res.setHeader('x-request-id', result.requestId);
    httpTools.sendJson(res, result.status, result.payload);
  } catch (error) {
    const normalized = normalizeAgentError(error);
    const requestId =
      headerString(req.headers['x-request-id']) || randomUUID();
    res.setHeader('x-request-id', requestId);
    httpTools.sendJson(res, normalized.status, {
      ok: false,
      requestId,
      error: {
        code: normalized.code,
        message: normalized.message,
        details: normalized.details,
      },
    });
  }
};
