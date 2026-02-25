import { AgentError } from './errors.mjs';

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {number} maxBytes
 */
export const readJsonBody = async (req, maxBytes = 1024 * 1024) => {
  /** @type {Buffer[]} */
  const chunks = [];
  let total = 0;

  for await (const chunk of req) {
    const bufferChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += bufferChunk.length;
    if (total > maxBytes) {
      throw new AgentError({
        status: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request body too large',
      });
    }
    chunks.push(bufferChunk);
  }

  if (chunks.length === 0) {
    return {};
  }

  const raw = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(raw);
  } catch {
    throw new AgentError({
      status: 400,
      code: 'INVALID_JSON',
      message: 'Request body must be valid JSON',
    });
  }
};

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
export const sendJson = (res, status, payload) => {
  const body = JSON.stringify(payload, null, 2);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(body);
};

/**
 * @param {import('node:http').IncomingMessage} req
 */
export const getClientIp = req => {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
};

/**
 * @param {URL} url
 * @returns {Record<string, unknown>}
 */
export const getQueryObject = url => {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [key, value] of url.searchParams.entries()) {
    out[key] = value;
  }
  return out;
};

/**
 * Normalize route aliases:
 * - /agent/... (primary)
 * - /agent/v1/... (alias)
 *
 * @param {string} pathname
 */
export const normalizeAgentPath = pathname => {
  if (pathname.startsWith('/agent/v1/')) {
    return `/agent/${pathname.slice('/agent/v1/'.length)}`;
  }
  return pathname;
};
