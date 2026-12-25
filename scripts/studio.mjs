import fs from 'node:fs';
import path from 'node:path';
import { fingerprintLock, verifyFrozenLock, privateBuild } from './workspace.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveToolchain } from './toolchain.mjs';
import { testControlEnvironment } from './test-controls.mjs';
const command = process.argv[2];
const selected = process.argv[3];
if (
  selected &&
  (!(
    (command === 'test:unit' && /^tests\/integration\/[a-zA-Z0-9.-]+\.test\.ts$/.test(selected)) ||
    (command === 'test:browser' && /^tests\/browser\/[a-zA-Z0-9.-]+\.spec\.mjs$/.test(selected))
  ) ||
    !fs.lstatSync(fileURLToPath(new URL('../' + selected, import.meta.url))).isFile())
)
  throw Error('Unsupported test selection');
const supported = [
  'doctor',
  'install',
  'typecheck',
  'build',
  'test:unit',
  'test:windows',
  'check:boundaries',
  'verify:migrations',
  'test:store',
  'resolve-lock',
  'serve',
  'test:browser',
  'check:ui',
  'format',
  'format:check',
  'quality:check',
];
if (process.argv.length > (selected ? 4 : 3) || !supported.includes(command))
  throw Error('Supported commands: doctor, install, format, format:check, quality:check');
const toolchain = await resolveToolchain();
const root = fileURLToPath(new URL('../', import.meta.url));

const attestation = path.join(toolchain.root, 'config/workspace.json');
if (command === 'serve') {
  verifyFrozenLock(root, attestation);
  const build = privateBuild(root, toolchain.root);
  await import(pathToFileURL(path.join(build.buildRoot, 'apps/runner/dist/main.js')).href);
} else if (!['install', 'doctor', 'resolve-lock'].includes(command)) {
  verifyFrozenLock(root, attestation);
  const fixtureEnv = testControlEnvironment(root, toolchain, command, selected);
  const commands = {
    'check:ui': ['scripts/check-ui.mjs'],
    'test:browser': [
      'node_modules/@playwright/test/cli.js',
      'test',
      '--config',
      'playwright.config.mjs',
    ],
    'test:store': ['--test', 'tests/windows/store-isolation.test.mjs'],
    typecheck: ['scripts/build.mjs', '--typecheck'],
    build: ['scripts/build.mjs'],
    'test:unit': ['node_modules/vitest/vitest.mjs', 'run'],
    'test:windows': ['--test', 'tests/windows/job-foundation.test.mjs'],
    'check:boundaries': ['scripts/check-boundaries.mjs'],
    'verify:migrations': ['scripts/verify-migrations.mjs'],
    format: ['node_modules/prettier/bin/prettier.cjs', '--write', '.'],
    'format:check': ['node_modules/prettier/bin/prettier.cjs', '--check', '.'],
    'quality:check': ['scripts/quality-check.mjs'],
  };
  const result = spawnSync(
    toolchain.tools[0].executable,
    [...commands[command], ...(selected ? [selected] : [])],
    {
      cwd: root,
      env: {
        ...process.env,
        ...fixtureEnv,
        STUDIO_PNPM: toolchain.tools[1].executable,
        TMP: path.join(toolchain.root, 'tmp'),
        TEMP: path.join(toolchain.root, 'tmp'),
        PATH: path.dirname(toolchain.tools[0].executable) + ';' + process.env.PATH,
      },
      shell: false,
      windowsHide: true,
      // The serialized regression suite has its own aggregate budget; adapter deadlines are unchanged.
      timeout: command === 'test:unit' ? 180000 : 120000,
      maxBuffer: 1048576,
    },
  );
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  process.exitCode = result.status ?? 1;
} else if (['install', 'resolve-lock'].includes(command)) {
  const result = spawnSync(
    toolchain.tools[1].executable,
    [
      ...toolchain.pnpmArgs,
      'install',
      command === 'install' ? '--frozen-lockfile' : '--lockfile-only',
      '--ignore-scripts',
      '--store-dir',
      path.join(toolchain.root, 'pnpm-store'),
    ],
    {
      cwd: root,
      shell: false,
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 1048576,
      env: {
        ...process.env,
        PATH: path.dirname(toolchain.tools[0].executable) + ';' + process.env.PATH,
      },
    },
  );
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  if (result.status !== 0) process.exitCode = result.status ?? 1;
  else if (command === 'install')
    fs.writeFileSync(
      attestation,
      JSON.stringify(
        { schemaVersion: 1, workspaceRoot: root, lockSha256: fingerprintLock(root) },
        null,
        2,
      ) + '\n',
      { mode: 0o600 },
    );
} else {
  verifyFrozenLock(root, attestation);
  const build = privateBuild(root, toolchain.root);
  const result = spawnSync(
    toolchain.tools[0].executable,
    [path.join(build.buildRoot, 'apps/runner/dist/main.js'), 'doctor'],
    { shell: false, windowsHide: true, timeout: 10000, maxBuffer: 65536 },
  );
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  process.exitCode = result.status ?? 1;
}
