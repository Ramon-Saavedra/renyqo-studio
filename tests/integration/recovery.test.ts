import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { FixtureRuntime } from '../../packages/platform-node/src/fixture-runtime.js';
import { superviseFixture } from '../../packages/platform-node/src/supervisor.js';
const temporary = process.env.STUDIO_TEST_TMP,
  helper = process.env.STUDIO_JOB_MANIFEST;
if (!temporary || !helper) throw Error('Private fixture configuration required');
const metrics = () => ({
  availableMemory: 10 * 1024 ** 3,
  freeDisk: 200 * 1024 ** 3,
  diskCapacity: 1000 * 1024 ** 3,
  cpuBusy: 0.1,
});
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
};
it('G11 REL-01 failure to commit ownership prevents suspended root execution', async () => {
  const directory = fs.mkdtempSync(path.join(temporary!, 'no-resume-')),
    fixture = path.join(directory, 'fixture.cjs');
  fs.copyFileSync('packages/platform-node/src/execution-fixture.cjs', fixture);
  const job = superviseFixture({
    node: process.execPath,
    helperManifest: helper!,
    directory,
    fixture,
    scenario: 'success',
    epoch: 'epoch',
    deadlineMs: 1000,
    identified: () => {
      throw Error('injected ownership persistence failure');
    },
    output: () => {
      throw Error('root must not execute');
    },
  });
  const result = await job.done;
  expect(result.reason).toBe('protocol-error');
  expect(fs.existsSync(path.join(directory, 'tree.json'))).toBe(false);
  expect(fs.existsSync(path.join(directory, 'result.json'))).toBe(false);
}, 10000);
it('G11 REL-04 runner crash closes Job and OS lease; restart marks interrupted without replay', async () => {
  const directory = fs.mkdtempSync(path.join(temporary!, 'runner-crash-'));
  const build = JSON.parse(
    fs.readFileSync(path.resolve(temporary!, '../config/build.json'), 'utf8'),
  ) as { buildRoot: string };
  let watcher: fs.FSWatcher, timer: ReturnType<typeof setTimeout>;
  const ready = new Promise<{ runId: string; tree: { root: number; descendant: number } }>(
    (resolve, reject) => {
      const check = () => {
        const file = path.join(directory, 'worker-ready.json');
        if (fs.existsSync(file)) resolve(JSON.parse(fs.readFileSync(file, 'utf8')));
      };
      watcher = fs.watch(directory, check);
      timer = setTimeout(() => reject(Error('worker readiness timeout')), 5000);
      check();
    },
  );
  const worker = spawn(
    process.execPath,
    [
      path.resolve('tests/fixtures/runtime-crash.cjs'),
      build.buildRoot,
      directory,
      helper!,
      path.resolve('packages/platform-node/src/execution-fixture.cjs'),
    ],
    { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, shell: false },
  );
  const exit = once(worker, 'close');
  let errors = '';
  worker.stderr.on('data', (chunk) => {
    if (errors.length < 4096) errors += chunk.toString();
  });
  try {
    const state = await ready;
    watcher!.close();
    clearTimeout(timer!);
    worker.kill();
    await exit;
    const end = Date.now() + 3000;
    while ((alive(state.tree.root) || alive(state.tree.descendant)) && Date.now() < end)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(alive(state.tree.root), errors).toBe(false);
    expect(alive(state.tree.descendant), errors).toBe(false);
    let runtime: FixtureRuntime | undefined;
    let failure: unknown;
    while (!runtime && Date.now() < end) {
      try {
        runtime = await FixtureRuntime.open({
          directory,
          node: process.execPath,
          helperManifest: helper!,
          fixture: path.resolve('packages/platform-node/src/execution-fixture.cjs'),
          installationId: 'crash-installation',
          migrations: path.resolve('migrations'),
          metrics,
        });
      } catch (error) {
        failure = error;
        if (!String(error).includes('INSTANCE_BUSY')) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    expect(runtime, String(failure)).toBeDefined();
    try {
      expect(runtime!.store.snapshot(state.runId)).toMatchObject({
        status: 'interrupted',
        cleanupStatus: 'needs-human-review',
      });
      const sequence = runtime!.store.snapshot(state.runId).lastSequence;
      runtime!.store.reconcile();
      expect(runtime!.store.snapshot(state.runId).lastSequence).toBe(sequence);
      expect(
        runtime!.store.db.prepare('SELECT * FROM resource_leases WHERE released_at IS NULL').all(),
      ).toHaveLength(1);
    } finally {
      await runtime!.close();
    }
  } finally {
    watcher!.close();
    clearTimeout(timer!);
    if (worker.exitCode === null && worker.signalCode === null) {
      worker.kill();
      await exit;
    }
  }
}, 15000);
