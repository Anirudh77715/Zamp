// Runs every test/*.test.js with node:test. The files are listed explicitly because test globs need Node 21+
// and PowerShell does not expand them, while this project supports Node 20.
//   npm test                     all unit tests
//   npm test -- --test-only      extra flags are passed through to node --test

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = fs
  .readdirSync(path.join(ROOT, 'test'))
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .map((f) => path.join('test', f));
const result = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], { cwd: ROOT, stdio: 'inherit' });
process.exit(result.status ?? 1);
