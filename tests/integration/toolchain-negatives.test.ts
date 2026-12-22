import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { publicToolEnvironment } from '../helpers/test-environment.mjs';
import { fingerprintLock, verifyFrozenLock } from '../../scripts/workspace.mjs';
const temporary = process.env.STUDIO_TEST_TMP;
if (!temporary) throw Error('Private temporary root required');
it('G10 rejects wrong runtime before composing native dependencies', () => {
  const wrong = process.env.STUDIO_WRONG_NODE;
  if (!wrong) throw Error('Explicit mismatched runtime fixture required');
  const result = spawnSync(
    wrong,
    [
      path.join(
        JSON.parse(fs.readFileSync(path.resolve(temporary, '../config/build.json'), 'utf8'))
          .buildRoot,
        'apps/runner/dist/main.js',
      ),
      'doctor',
    ],
    { shell: false, env: publicToolEnvironment(), timeout: 5000, maxBuffer: 16384 },
  );
  expect(result.status).not.toBe(0);
  expect(result.stderr.toString()).toContain('RUNTIME_MISMATCH');
});
it('G10 rejects changed lock fingerprints', () => {
  const dir = fs.mkdtempSync(path.join(temporary, 'lock-fingerprint-'));
  const lock = path.join(dir, 'pnpm-lock.yaml'),
    attestation = path.join(dir, 'attestation.json');
  fs.writeFileSync(lock, 'original');
  fs.writeFileSync(
    attestation,
    JSON.stringify({ schemaVersion: 1, workspaceRoot: dir, lockSha256: fingerprintLock(dir) }),
  );
  verifyFrozenLock(dir, attestation);
  fs.appendFileSync(lock, 'changed');
  expect(() => verifyFrozenLock(dir, attestation)).toThrow('fingerprint mismatch');
});
it('G10 frozen install rejects manifest and lock disagreement offline', () => {
  const pnpm = process.env.STUDIO_PNPM;
  if (!pnpm) throw Error('Private pnpm required');
  const store = path.resolve(temporary, '../pnpm-store');
  const dir = fs.mkdtempSync(path.join(temporary, 'frozen-negative-'));
  for (const name of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'])
    fs.copyFileSync(name, path.join(dir, name));
  for (const name of [
    'packages/contracts',
    'packages/engine',
    'packages/platform-node',
    'apps/runner',
  ]) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.copyFileSync(path.join(name, 'package.json'), path.join(dir, name, 'package.json'));
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  pkg.devDependencies.typescript = '7.1.1';
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  const result = spawnSync(
    pnpm,
    [
      'install',
      '--frozen-lockfile',
      '--ignore-scripts',
      '--offline',
      '--lockfile-only',
      '--store-dir',
      store,
    ],
    { cwd: dir, env: publicToolEnvironment(), shell: false, timeout: 10000, maxBuffer: 65536 },
  );
  expect(result.status).not.toBe(0);
  expect(result.stdout.toString() + result.stderr.toString()).toMatch(/lockfile|LOCKFILE/);
});
