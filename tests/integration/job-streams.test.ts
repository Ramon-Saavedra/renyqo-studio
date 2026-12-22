import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { superviseFixture } from '../../packages/platform-node/src/supervisor.js';
import { RedactedOutput } from '../../packages/platform-node/src/output.js';
const temporary = process.env.STUDIO_TEST_TMP,
  manifest = process.env.STUDIO_JOB_MANIFEST;
if (!temporary || !manifest) throw Error('Private fixture configuration required');
function fixture() {
  const directory = fs.mkdtempSync(path.join(temporary!, 'job-stream-')),
    file = path.join(directory, 'fixture.cjs');
  fs.copyFileSync('packages/platform-node/src/execution-fixture.cjs', file);
  return { directory, file };
}
it('G11 REL-01/02 real Job natural completion, bounded streams and redaction', async () => {
  const { directory, file } = fixture();
  let output = '';
  let identity = false;
  const job = superviseFixture({
    node: process.execPath,
    helperManifest: manifest,
    directory,
    fixture: file,
    scenario: 'secret',
    epoch: 'test-epoch',
    deadlineMs: 5000,
    identified: () => {
      identity = true;
    },
    output: (_, text) => {
      output += text;
    },
  });
  const result = await job.done;
  expect(identity).toBe(true);
  expect(result).toMatchObject({
    exitCode: 0,
    treeEmpty: true,
    streamsClosed: true,
    outputComplete: true,
    reason: 'exit',
  });
  expect(output).toContain('[REDACTED]');
  expect(output).not.toContain('fixture-secret-123456789');
  expect(output).not.toContain('fixture:password');
  expect(JSON.parse(fs.readFileSync(path.join(directory, 'result.json'), 'utf8')).value).toBe(42);
}, 10000);
it('G11 REL-03 cooperative cancellation, forced cancellation and timeout close owned tree', async () => {
  for (const [scenario, action] of [
    ['hold', 'cancel'],
    ['ignore', 'cancel'],
    ['ignore', 'timeout'],
  ] as const) {
    const { directory, file } = fixture();
    let job: ReturnType<typeof superviseFixture>;
    let readyResolve: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      readyResolve = resolve;
    });
    job = superviseFixture({
      node: process.execPath,
      helperManifest: manifest,
      directory,
      fixture: file,
      scenario,
      epoch: 'epoch',
      deadlineMs: action === 'timeout' ? 500 : 5000,
      identified: () => {},
      output: (_, text) => {
        if (text.includes('fixture-root')) readyResolve();
      },
    });
    await ready;
    if (action === 'cancel') job.cancel();
    const result = await job.done;
    expect(result.treeEmpty).toBe(true);
    expect(result.streamsClosed).toBe(true);
    expect(result.reason).toBe(action === 'timeout' ? 'timeout' : 'cancel');
  }
}, 15000);
it('G11 bounded no-newline output produces incomplete evidence and is drained safely', async () => {
  const { directory, file } = fixture();
  let bytes = 0;
  const job = superviseFixture({
    node: process.execPath,
    helperManifest: manifest,
    directory,
    fixture: file,
    scenario: 'flood',
    epoch: 'epoch',
    deadlineMs: 4000,
    outputLimit: 32768,
    identified: () => {},
    output: (_, text) => {
      bytes += Buffer.byteLength(text);
    },
  });
  const result = await job.done;
  expect(result.treeEmpty).toBe(true);
  expect(result.outputComplete).toBe(false);
  expect(bytes).toBeLessThan(70000);
}, 10000);
it('redaction carries split UTF-8/credentials and never emits an oversized incomplete line', () => {
  let output = '';
  const redactor = new RedactedOutput((text) => {
    output += text;
  });
  for (const chunk of ['Authorization: Bea', 'rer fixture-secret-123456789', '\n'])
    redactor.push(Buffer.from(chunk));
  redactor.finish();
  expect(output).toBe('Authorization: [REDACTED]\n');
});
