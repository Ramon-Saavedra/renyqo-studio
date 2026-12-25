import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { publicToolEnvironment } from '../helpers/test-environment.mjs';

it('G12 boundary policy permits only the reviewed verified formatter metadata call site', () => {
  const dir = fs.mkdtempSync(path.join(process.env.STUDIO_TEST_TMP!, 'backend-boundaries-'));
  for (const pkg of ['contracts', 'engine', 'platform-node'])
    fs.mkdirSync(path.join(dir, 'packages', pkg, 'src'), { recursive: true });
  for (const app of ['runner', 'ui'])
    fs.mkdirSync(path.join(dir, 'apps', app, 'src'), { recursive: true });
  const approved = path.join(dir, 'packages/platform-node/src/backend-repository.ts');
  const other = path.join(dir, 'packages/platform-node/src/other.ts');
  const checker = path.resolve('scripts/check-boundaries.mjs');
  const run = () =>
    spawnSync(process.execPath, [checker], {
      cwd: dir,
      env: publicToolEnvironment(),
      shell: false,
      windowsHide: true,
      timeout: 10000,
    });
  fs.writeFileSync(approved, "import(pathToFileURL(path.join(formatter, 'index.mjs')).href);");
  expect(run().status).toBe(0);
  for (const input of [
    'import(name);',
    "import(pathToFileURL(path.join(formatter, 'other.mjs')).href);",
    'require(name);',
  ]) {
    fs.writeFileSync(approved, input);
    expect(run().status).not.toBe(0);
  }
  fs.writeFileSync(approved, '');
  fs.writeFileSync(other, "import(pathToFileURL(path.join(formatter, 'index.mjs')).href);");
  expect(run().status).not.toBe(0);
});
