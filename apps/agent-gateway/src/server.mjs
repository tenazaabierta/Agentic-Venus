import { createServer } from 'node:http';

import { createRuntime, handleNodeHttp } from './app.mjs';
import { getClientIp, getQueryObject, readJsonBody, sendJson } from './http-utils.mjs';

/**
 * @param {{ fetchImpl?: typeof fetch; configOverride?: import('./config.mjs').AgentGatewayConfig }} [options]
 */
export const startServer = async options => {
  const runtime = await createRuntime(options);

  const server = createServer((req, res) => {
    void handleNodeHttp(runtime, req, res, {
      readJsonBody,
      sendJson,
      getQueryObject,
      getClientIp,
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(runtime.config.port, runtime.config.host, () => resolve(undefined));
  });

  return {
    server,
    runtime,
  };
};
