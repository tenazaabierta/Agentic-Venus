import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configDir = path.join(rootDir, 'config');
const examplePath = path.join(configDir, 'client.example.json');
const outputPath = path.join(configDir, 'client.json');

const argv = process.argv.slice(2);
const getFlag = flag => {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  return argv[index + 1];
};

const hasFlag = flag => argv.includes(flag);

const main = async () => {
  const force = hasFlag('--force');

  const exampleRaw = await readFile(examplePath, 'utf8');
  /** @type {Record<string, any>} */
  const config = JSON.parse(exampleRaw);

  const protocolName = getFlag('--name');
  const protocolSlug = getFlag('--slug');
  const chains = getFlag('--chains');
  const apiBaseUrl = getFlag('--api-base-url');

  if (protocolName) {
    config.protocol.name = protocolName;
    config.branding.displayName = protocolName;
  }
  if (protocolSlug) {
    config.protocol.slug = protocolSlug;
    config.branding.primaryDomain = `app.${protocolSlug}.example`;
    config.branding.assetsPrefix = `/branding/${protocolSlug}`;
  }
  if (chains) {
    config.protocol.chains = chains
      .split(',')
      .map(value => value.trim())
      .filter(Boolean);
  }
  if (apiBaseUrl) {
    config.agent.apiBaseUrl = apiBaseUrl;
  }

  await mkdir(configDir, { recursive: true });

  if (!force) {
    try {
      await readFile(outputPath, 'utf8');
      console.error('config/client.json already exists. Use --force to overwrite.');
      process.exitCode = 1;
      return;
    } catch {
      // continue
    }
  }

  await writeFile(outputPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  console.log(`Wrote ${path.relative(rootDir, outputPath)}`);
};

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
