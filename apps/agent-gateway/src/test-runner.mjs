import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const testDir = path.join(packageDir, 'test');
const testFiles = readdirSync(testDir)
  .filter(file => file.endsWith('.test.mjs'))
  .sort()
  .map(file => path.join(testDir, file));

const result = spawnSync(process.execPath, ['--test', ...testFiles], {
  stdio: 'inherit',
  cwd: packageDir,
});

process.exitCode = result.status ?? 1;
