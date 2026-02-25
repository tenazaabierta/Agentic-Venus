import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentFilePath = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFilePath);

export const repoRoot = path.resolve(currentDir, '../../..');
export const agentDir = path.join(repoRoot, 'agent');
export const configDir = path.join(repoRoot, 'config');
export const capabilitiesPath = path.join(agentDir, 'capabilities.json');
export const manifestPath = path.join(agentDir, 'manifest.json');
export const schemasDir = path.join(agentDir, 'schemas');
