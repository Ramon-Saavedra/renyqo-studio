import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { superviseFixture } from '../../packages/platform-node/src/supervisor.js';
const temporary = process.env.STUDIO_TEST_TMP!,
  helper = process.env.STUDIO_JOB_MANIFEST!;
it('SEC05 a suspended Job pins the fixture and private ancestors against write/rename/junction swaps before resume', async () => {
  const directory = fs.mkdtempSync(path.join(temporary, 'path-pinned-')),
    fixture = path.join(directory, 'fixture.cjs');
  fs.copyFileSync('packages/platform-node/src/execution-fixture.cjs', fixture);
  let checked = false;
  const job = superviseFixture({
    node: process.execPath,
    helperManifest: helper,
    directory,
    fixture,
    scenario: 'success',
    epoch: 'path-test',
    deadlineMs: 5000,
    identified: () => {
      expect(() => fs.renameSync(fixture, fixture + '.moved')).toThrow();
      expect(() => fs.writeFileSync(fixture, 'throw Error("substituted")')).toThrow();
      expect(() => fs.renameSync(directory, directory + '-moved')).toThrow();
      checked = true;
    },
    output: () => {},
  });
  const result = await job.done;
  expect(checked).toBe(true);
  expect(result).toMatchObject({
    reason: 'exit',
    exitCode: 0,
    treeEmpty: true,
    streamsClosed: true,
  });
  expect(JSON.parse(fs.readFileSync(path.join(directory, 'result.json'), 'utf8')).value).toBe(42);
  // Pins end with verified closure; this test owns both paths and now can rename its fixture.
  fs.renameSync(fixture, fixture + '.after');
  expect(fs.existsSync(fixture + '.after')).toBe(true);
}, 10000);
it('SEC05 native digest mismatch rejects the copied fixed fixture before process creation', async () => {
  const manifest = JSON.parse(fs.readFileSync(helper, 'utf8')) as { artifact: string },
    directory = fs.mkdtempSync(path.join(temporary, 'digest-denied-')),
    fixture = path.join(directory, 'fixture.cjs');
  fs.copyFileSync('packages/platform-node/src/execution-fixture.cjs', fixture);
  const child = spawn(
    manifest.artifact,
    [process.execPath, fixture, directory, 'stream', 'success', '0'.repeat(64)],
    { stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true },
  );
  let output = '',
    error = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    error += chunk;
  });
  const [code] = await once(child, 'close');
  expect(code).toBe(1);
  expect(error).toContain('Fixture digest mismatch');
  expect(output).not.toContain('assigned:');
  expect(fs.existsSync(path.join(directory, 'tree.json'))).toBe(false);
}, 10000);
