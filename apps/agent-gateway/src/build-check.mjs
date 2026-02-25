import { loadCapabilities } from './capabilities.mjs';
import { SchemaRegistry } from './schema-registry.mjs';

const run = async () => {
  const registry = new SchemaRegistry();
  const catalog = await loadCapabilities();

  for (const capability of catalog.capabilities) {
    if (typeof capability.inputSchema === 'string') {
      await registry.get(capability.inputSchema);
    }
    if (typeof capability.outputSchema === 'string') {
      await registry.get(capability.outputSchema);
    }
  }

  console.log(`Validated capability catalog and schemas (${catalog.capabilities.length} capabilities)`);
};

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
