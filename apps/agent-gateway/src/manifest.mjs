import { readJsonFileIfExists } from './file-utils.mjs';
import { manifestPath } from './pathing.mjs';

/**
 * @param {{
 *   config: import('./config.mjs').AgentGatewayConfig;
 *   capabilitiesCatalog: { version: string; capabilities: Array<Record<string, unknown>> };
 * }} input
 */
export const loadOrCreateManifest = async input => {
  const manifestFromDisk = await readJsonFileIfExists(manifestPath);
  if (manifestFromDisk && typeof manifestFromDisk === 'object' && !Array.isArray(manifestFromDisk)) {
    return {
      manifest: /** @type {Record<string, unknown>} */ (manifestFromDisk),
      loadedFromDisk: true,
    };
  }

  return {
    loadedFromDisk: false,
    manifest: {
      version: '1.0.0',
      manifestVersion: 'v1',
      name: `${input.config.protocol.name} Agent Manifest`,
      protocol: {
        name: input.config.protocol.name,
        slug: input.config.protocol.slug,
        chains: input.config.protocol.chains,
      },
      templateMode: input.config.templateMode,
      endpoints: {
        manifest: '/agent/manifest',
        capabilities: '/agent/capabilities',
        readsBase: '/agent/reads',
        actionsBase: '/agent/actions',
      },
      capabilitiesCatalogVersion: input.capabilitiesCatalog.version,
      generated: true,
      note: 'Generated fallback manifest because agent/manifest.json was not found. Add a static manifest in Phase 4.',
    },
  };
};
