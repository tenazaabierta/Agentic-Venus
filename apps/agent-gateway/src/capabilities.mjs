import { readJsonFileIfExists } from './file-utils.mjs';
import { capabilitiesPath } from './pathing.mjs';

/**
 * @returns {Promise<{ version: string; capabilities: Array<Record<string, unknown>> }>}
 */
export const loadCapabilities = async () => {
  const data = await readJsonFileIfExists(capabilitiesPath);
  if (!data || typeof data !== 'object' || !('capabilities' in data) || !Array.isArray(data.capabilities)) {
    throw new Error(`Invalid capabilities file: ${capabilitiesPath}`);
  }

  return /** @type {{ version: string; capabilities: Array<Record<string, unknown>> }} */ (data);
};

/**
 * @param {{ capabilities: Array<Record<string, unknown>> }} catalog
 * @param {string} capabilityName
 */
export const findCapability = (catalog, capabilityName) =>
  catalog.capabilities.find(capability => capability.name === capabilityName);
