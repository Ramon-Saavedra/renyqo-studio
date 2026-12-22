import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  FixtureRuntime,
  acquireRuntimeLease,
} from '../../packages/platform-node/src/fixture-runtime.js';
const temporary = process.env.STUDIO_TEST_TMP,
  helper = process.env.STUDIO_JOB_MANIFEST;
if (!temporary || !helper) throw Error('Private fixture configuration required');
const metrics = () => ({
  availableMemory: 10 * 1024 ** 3,
  freeDisk: 200 * 1024 ** 3,
  diskCapacity: 1000 * 1024 ** 3,
  cpuBusy: 0.1,
});
function options(directory: string) {
  return {
    directory,
    node: process.execPath,
    helperManifest: helper!,
    fixture: path.resolve('packages/platform-node/src/execution-fixture.cjs'),
    installationId: 'shutdown-test',
    migrations: path.resolve('migrations'),
    metrics,
  };
}
it('RES-12 ten shutdown requests are idempotent, cancel queued work and release only the owned lease', async () => {
  const directory = fs.mkdtempSync(path.join(temporary!, 'shutdown-')),
    runtime = await FixtureRuntime.open(options(directory));
  runtime.registerHuman('human');
  const plan = runtime.seal('human', 'hold'),
    approval = runtime.store.approve('human', plan.id, plan.digest),
    run = runtime.store.enqueue('human', plan.id, plan.digest, approval, 'queued');
  await Promise.all(Array.from({ length: 10 }, () => runtime.close()));
  const next = await FixtureRuntime.open(options(directory));
  try {
    expect(next.store.snapshot(run.id).status).toBe('canceled');
  } finally {
    await next.close();
  }
});
it('failed bootstrap releases its Windows lease even when the fixture cannot be read', async () => {
  const directory = fs.mkdtempSync(path.join(temporary!, 'bootstrap-failure-'));
  await expect(
    FixtureRuntime.open({ ...options(directory), fixture: path.join(directory, 'absent.cjs') }),
  ).rejects.toThrow();
  const release = await acquireRuntimeLease(helper!, directory);
  await release();
});
