import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { publicToolEnvironment } from '../helpers/test-environment.mjs';
const temporary = process.env.STUDIO_TEST_TMP;
if (!temporary) throw Error('Private temporary root required');
it('G10 SEC-09 parser denies OS imports, dynamic imports, cross-package paths and cycles', () => {
  const dir = fs.mkdtempSync(path.join(temporary, 'boundaries-'));
  for (const pkg of ['contracts', 'engine', 'platform-node'])
    fs.mkdirSync(path.join(dir, 'packages', pkg, 'src'), { recursive: true });
  for (const app of ['runner', 'ui'])
    fs.mkdirSync(path.join(dir, 'apps', app, 'src'), { recursive: true });
  const entry = path.join(dir, 'packages/engine/src/index.ts');
  const checker = path.resolve('scripts/check-boundaries.mjs');
  const run = () =>
    spawnSync(process.execPath, [checker], {
      cwd: dir,
      env: publicToolEnvironment(),
      shell: false,
      timeout: 10000,
      maxBuffer: 16384,
    });
  expect(run().status).toBe(0);
  for (const input of [
    "import fs from 'node:fs';",
    "const name='node:fs';import(name);",
    "export * from '../../contracts/src/index.js';",
    "export * from './cycle.js';",
  ]) {
    fs.writeFileSync(entry, input);
    fs.writeFileSync(path.join(dir, 'packages/engine/src/cycle.ts'), "export * from './index.js';");
    expect(run().status).not.toBe(0);
  }
});
