import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { FixtureRuntime } from '../../packages/platform-node/src/fixture-runtime.js';
it('G11 RES07 sustained injected hard RAM pressure cancels a real owned Job without allocating pressure on the host', async () => {
  const directory = fs.mkdtempSync(path.join(process.env.STUDIO_TEST_TMP!, 'hard-pressure-'));
  let samples = 0;
  const runtime = await FixtureRuntime.open({
    directory,
    node: process.execPath,
    helperManifest: process.env.STUDIO_JOB_MANIFEST!,
    fixture: path.resolve('packages/platform-node/src/execution-fixture.cjs'),
    installationId: 'pressure-test',
    migrations: path.resolve('migrations'),
    metrics: () => ({
      availableMemory: ++samples === 1 ? 10 * 1024 ** 3 : 2 * 1024 ** 3,
      freeDisk: 200 * 1024 ** 3,
      diskCapacity: 1000 * 1024 ** 3,
      cpuBusy: 0.1,
    }),
  });
  try {
    runtime.registerHuman('human');
    const plan = runtime.seal('human', 'hold'),
      approval = runtime.store.approve('human', plan.id, plan.digest),
      run = runtime.store.enqueue('human', plan.id, plan.digest, approval, crypto.randomUUID());
    const result = await runtime.run(run.id, 30000);
    expect(samples).toBeGreaterThanOrEqual(4);
    expect(result.status).toBe('canceled');
    expect(result.cleanupStatus).toBe('complete');
    expect(result.result).toMatchObject({ accepted: false });
    expect(
      runtime.store.db.prepare('SELECT * FROM resource_leases WHERE released_at IS NULL').all(),
    ).toHaveLength(0);
  } finally {
    await runtime.close();
  }
}, 25000);
