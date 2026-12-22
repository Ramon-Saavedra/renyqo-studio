import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  approvedRoot,
  approvedNode,
  approvedPnpm,
  policy,
  assertPolicy,
  assertEffective,
  pnpmArguments,
} from '../../scripts/store-policy.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
const base = fs.mkdtempSync(path.join(approvedRoot, 'tmp/store-remediation-'));
const env = { ...process.env };
for (const key of Object.keys(env)) if (/^(npm_|pnpm_|corepack_)/i.test(key)) delete env[key];
const runtime = { executable: approvedNode, version: 'v22.24.0' };
function fixture(
  config = policy,
  pkg = { packageManager: 'pnpm@12.30.1', engines: { node: '22.24.0' } },
) {
  const dir = fs.mkdtempSync(path.join(base, 'case-'));
  fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), JSON.stringify(config));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  return dir;
}
function run(dir, args, overrides = {}) {
  return spawnSync(approvedPnpm, [...pnpmArguments(), ...args], {
    cwd: dir,
    shell: false,
    windowsHide: true,
    env: { ...env, ...overrides },
    timeout: 10000,
    maxBuffer: 65536,
  });
}
test('approved policy and effective private store are accepted', () => {
  const dir = fixture();
  assert.doesNotThrow(() => assertPolicy(dir, env, runtime));
  const result = run(dir, ['config', 'list', '--json']);
  assert.equal(result.status, 0, result.stderr.toString());
  assertEffective(JSON.parse(result.stdout.toString()));
});
test('missing, incorrect and unexpected policy rejected before toolchain/dependency calls', () => {
  for (const bad of [
    { ...policy, storeDir: undefined },
    { ...policy, storeDir: path.join(base, 'redirect') },
    { ...policy, pmOnFail: 'download' },
    { ...policy, verifyDepsBeforeRun: 'install' },
    { ...policy, include: ['untrusted.yaml'] },
  ]) {
    const dir = fixture(bad);
    fs.mkdirSync(path.join(dir, 'scripts'));
    for (const name of [
      'studio.mjs',
      'toolchain.mjs',
      'workspace.mjs',
      'store-policy.mjs',
      'test-controls.mjs',
    ])
      fs.copyFileSync(path.join(root, 'scripts', name), path.join(dir, 'scripts', name));
    const result = spawnSync(approvedNode, [path.join(dir, 'scripts/studio.mjs'), 'install'], {
      env,
      cwd: dir,
      shell: false,
      timeout: 5000,
      maxBuffer: 16384,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr.toString(), /workspace policy/);
    assert.equal(fs.existsSync(path.join(dir, 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(base, 'redirect')), false);
  }
});
test('configuration environment overrides and wrong runtimes cannot reach operations', () => {
  const dir = fixture();
  for (const key of [
    'PNPM_CONFIG_STORE_DIR',
    'npm_config_store_dir',
    'PNPM_CONFIG_PM_ON_FAIL',
    'PNPM_HOME',
    'npm_execpath',
    'COREPACK_ENABLE_STRICT',
    'NODE_OPTIONS',
  ])
    assert.throws(
      () => assertPolicy(dir, { ...env, [key]: path.join(base, 'redirect') }, runtime),
      /override/,
    );
  assert.throws(
    () => assertPolicy(dir, { ...env, STUDIO_PNPM: path.join(base, 'pnpm.exe') }, runtime),
    /package manager mismatch/,
  );
  assert.throws(
    () => assertPolicy(dir, env, { ...runtime, version: 'v24.14.0' }),
    /runtime mismatch/,
  );
  assert.throws(
    () => assertPolicy(dir, env, { ...runtime, executable: path.join(base, 'node.exe') }),
    /runtime mismatch/,
  );
});
test('real launcher rejects store override before dependency operations', () => {
  const redirect = path.join(base, 'env-store');
  const result = spawnSync(approvedNode, [path.join(root, 'scripts/studio.mjs'), 'install'], {
    cwd: root,
    env: { ...env, PNPM_CONFIG_STORE_DIR: redirect },
    shell: false,
    timeout: 5000,
    maxBuffer: 16384,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr.toString(), /environment override/);
  assert.equal(fs.existsSync(redirect), false);
});
test('CLI fixed store has precedence over an isolated environment redirect', () => {
  const dir = fixture(),
    redirect = path.join(base, 'query-only-store');
  const result = run(dir, ['config', 'list', '--json'], { PNPM_CONFIG_STORE_DIR: redirect });
  assert.equal(result.status, 0, result.stderr.toString());
  assertEffective(JSON.parse(result.stdout.toString()));
  assert.equal(fs.existsSync(redirect), false);
});
test('package manager declaration mismatch fails before dependency operations', () => {
  const dir = fixture(policy, { packageManager: 'pnpm@9.0.0', engines: { node: '22.24.0' } });
  assert.throws(() => assertPolicy(dir, env, runtime), /declaration/);
});
test('native pnpm cannot switch managers or auto-install before a script', () => {
  for (const mismatch of [false, true]) {
    const dir = fixture(policy, {
      packageManager: mismatch ? 'pnpm@9.0.0' : 'pnpm@12.30.1',
      engines: { node: '22.24.0' },
      dependencies: { '@sinclair/typebox': '0.34.52' },
      scripts: { marker: "node -e \"require('fs').writeFileSync('EXECUTED','bad')\"" },
    });
    const result = run(dir, ['run', 'marker']);
    assert.notEqual(result.status, 0);
    assert.equal(fs.existsSync(path.join(dir, 'EXECUTED')), false);
    assert.equal(fs.existsSync(path.join(dir, 'node_modules')), false);
    assert.match(
      result.stdout.toString() + result.stderr.toString(),
      mismatch ? /manager|pnpm.*9\.0\.0|version/i : /out.of.date|install|dependencies|lockfile/i,
    );
  }
});
