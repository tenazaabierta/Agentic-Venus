import { AgentError } from './errors.mjs';

/**
 * @param {{
 *   apiBaseUrl: string;
 *   allowlistedPaths: string[];
 *   fetchImpl?: typeof fetch;
 * }} input
 */
export const createProtocolApiClient = input => {
  const fetchImpl = input.fetchImpl ?? fetch;

  return {
    /**
     * @param {{ path: string; params?: Record<string, unknown> }} req
     */
    async get(req) {
      if (!input.allowlistedPaths.includes(req.path)) {
        throw new AgentError({
          status: 403,
          code: 'UPSTREAM_PATH_NOT_ALLOWLISTED',
          message: 'Requested upstream path is not allowlisted',
          details: { path: req.path },
        });
      }

      const url = new URL(req.path, input.apiBaseUrl);
      if (req.params) {
        for (const [key, value] of Object.entries(req.params)) {
          if (value === undefined || value === null) {
            continue;
          }
          url.searchParams.set(key, String(value));
        }
      }

      const response = await fetchImpl(url, {
        headers: {
          Accept: 'application/json',
          'Accept-Version': 'stable',
        },
      });

      let payload = undefined;
      try {
        payload = await response.json();
      } catch {
        payload = undefined;
      }

      if (!response.ok) {
        throw new AgentError({
          status: 502,
          code: 'UPSTREAM_ERROR',
          message: 'Upstream protocol API request failed',
          details: {
            upstreamStatus: response.status,
            path: req.path,
          },
        });
      }

      return {
        upstreamStatus: response.status,
        endpoint: req.path,
        payload,
      };
    },
  };
};
