/**
 * @typedef {{
 *   status: number;
 *   code: string;
 *   message: string;
 *   details?: unknown;
 * }} AgentErrorShape
 */

export class AgentError extends Error {
  /**
   * @param {AgentErrorShape} input
   */
  constructor(input) {
    super(input.message);
    this.name = 'AgentError';
    this.status = input.status;
    this.code = input.code;
    this.details = input.details;
  }
}

/**
 * @param {unknown} err
 * @returns {AgentError}
 */
export const normalizeAgentError = err => {
  if (err instanceof AgentError) {
    return err;
  }

  if (err instanceof Error) {
    return new AgentError({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: err.message,
    });
  }

  return new AgentError({
    status: 500,
    code: 'INTERNAL_ERROR',
    message: 'Unknown internal error',
    details: err,
  });
};
