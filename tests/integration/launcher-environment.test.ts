import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { publicToolEnvironment } from '../helpers/test-environment.mjs';
import { negativeRuntimeFixture, testControlEnvironment } from '../../scripts/test-controls.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const privateRoot = path.resolve(process.env.LOCALAPPDATA!, 'RenyqoStudio');

it('C2 real launcher rejects external internal-control overrides before every supported operation', () => {
  const redirect = fs.mkdtempSync(path.join(process.env.STUDIO_TEST_TMP!, 'caller-control-'));
  for (const command of [
    'serve',
    'install',
    'resolve-lock',
    'build',
    'test:unit',
    'test:windows',
    'test:browser',
    'quality:check',
  ]) {
    for (const key of [
      'STUDIO_WRONG_NODE',
      'studio_job_manifest',
      'STUDIO_TEST_TMP',
      'STUDIO_FUTURE_CONTROL',
    ]) {
      const result = spawnSync(process.execPath, [path.join(root, 'scripts/studio.mjs'), command], {
        cwd: root,
        env: { ...publicToolEnvironment(), [key]: path.join(redirect, 'untrusted.exe') },
        encoding: 'utf8',
        windowsHide: true,
        shell: false,
        timeout: 5000,
      });
      expect(result.status, `${command}/${key}`).not.toBe(0);
      expect(result.stderr).toContain('Unsupported toolchain environment override');
      expect(result.stderr).toContain(key);
    }
  }
  expect(fs.readdirSync(redirect)).toEqual([]);
}, 15000);

it('C2 internal fixture values are verified and confined to their intended test commands', () => {
  const tools = { root: privateRoot };
  for (const command of ['serve', 'build', 'quality:check', 'test:browser', 'test:store'])
    expect(testControlEnvironment(root, tools, command)).toEqual({});
  const windows = testControlEnvironment(root, tools, 'test:windows');
  expect(windows.STUDIO_TEST_TMP).toBe(path.join(privateRoot, 'tmp'));
  expect(windows.STUDIO_JOB_MANIFEST).toContain(path.join('tools', 'windows-job-host'));
  expect(windows).not.toHaveProperty('STUDIO_WRONG_NODE');
  const selected = testControlEnvironment(
    root,
    tools,
    'test:unit',
    'tests/integration/quality-enforcement.test.ts',
  );
  expect(selected).not.toHaveProperty('STUDIO_WRONG_NODE');
  const wrong = negativeRuntimeFixture();
  expect(wrong.executable).toBe('C:/Program Files/nodejs/node.exe');
  expect(wrong.version).toBe('v24.14.0');
  expect(wrong.source).toBe('https://nodejs.org/dist/v24.14.0/SHASUMS256.txt');
  expect(wrong.purpose).toBe('Negative version-mismatch fixture only');
});
