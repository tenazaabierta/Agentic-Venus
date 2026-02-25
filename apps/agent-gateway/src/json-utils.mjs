/**
 * @param {string} value
 * @returns {unknown}
 */
export const safeJsonParse = value => {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
};

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export const isRecord = value =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
