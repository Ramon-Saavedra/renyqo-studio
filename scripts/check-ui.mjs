import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveToolchain } from './toolchain.mjs';
import { verifyFrozenLock } from './workspace.mjs';
import { isolateSvelte } from './isolate-svelte.mjs';

if (process.argv.length !== 2) throw Error('UI check accepts no arguments');
const root = fileURLToPath(new URL('../', import.meta.url));
const tools = await resolveToolchain();
verifyFrozenLock(root, path.join(tools.root, 'config/workspace.json'));
const sandbox = path.join(tools.root, 'artifacts/ui-checks', randomUUID());
fs.mkdirSync(sandbox, { recursive: true });
for (const relative of [
  'apps/ui/src',
  'apps/ui/tsconfig.json',
  'apps/ui/package.json',
  'packages/contracts/src',
  'packages/contracts/package.json',
])
  fs.cpSync(path.join(root, relative), path.join(sandbox, relative), {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
function link(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.symlinkSync(fs.realpathSync(source), target, 'junction');
}
link(
  path.join(root, 'apps/ui/node_modules/@sveltejs/ts-content-mapper'),
  path.join(sandbox, 'apps/ui/node_modules/@sveltejs/ts-content-mapper'),
);
link(
  path.join(root, 'packages/contracts/node_modules/@sinclair/typebox'),
  path.join(sandbox, 'packages/contracts/node_modules/@sinclair/typebox'),
);
const isolated = isolateSvelte(root, path.join(sandbox, 'apps/ui'));
const result = spawnSync(
  process.execPath,
  [
    path.join(root, 'node_modules/svelte-check/bin/svelte-check'),
    '--workspace',
    path.join(sandbox, 'apps/ui'),
    '--tsconfig',
    path.join(sandbox, 'apps/ui/tsconfig.json'),
    '--fail-on-warnings',
  ],
  {
    cwd: sandbox,
    env: process.env,
    shell: false,
    windowsHide: true,
    timeout: 60000,
    maxBuffer: 1048576,
  },
);
process.stdout.write(result.stdout ?? '');
process.stderr.write(result.stderr ?? '');
isolated.verifySourceUnchanged();
console.log(
  JSON.stringify({
    gate: 'svelte-semantic',
    isolatedPackage: true,
    installedSourceUnchanged: true,
  }),
);
process.exitCode = result.status ?? 1;
