import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  FixtureRuntime,
  acquireRuntimeLease,
} from '../../packages/platform-node/src/fixture-runtime.js';
import { fixtureAdmission } from '../../packages/engine/src/index.js';
const temporary = process.env.STUDIO_TEST_TMP,
  helper = process.env.STUDIO_JOB_MANIFEST;
if (!temporary || !helper) throw Error('Private fixture configuration required');
const budget = {
  availableMemory: 10 * 1024 ** 3,
  freeDisk: 200 * 1024 ** 3,
  diskCapacity: 1000 * 1024 ** 3,
  cpuBusy: 0.1,
};
async function open(overrides: Partial<Parameters<typeof FixtureRuntime.open>[0]> = {}) {
  const directory = fs.mkdtempSync(path.join(temporary!, 'runtime-'));
  return FixtureRuntime.open({
    directory,
    node: process.execPath,
    helperManifest: helper!,
    fixture: path.resolve('packages/platform-node/src/execution-fixture.cjs'),
    installationId: 'test-installation',
    migrations: path.resolve('migrations'),
    metrics: () => budget,
    ...overrides,
  });
}
function queued(
  runtime: FixtureRuntime,
  scenario: 'success' | 'failure' | 'no-evidence' | 'secret' | 'hold' = 'success',
) {
  const principal = 'human';
  const plan = runtime.seal(principal, scenario),
    approval = runtime.store.approve(principal, plan.id, plan.digest);
  return runtime.store.enqueue(principal, plan.id, plan.digest, approval, crypto.randomUUID());
}
it('G11 B/E human approval -> real Job -> artifact metadata -> durable replay -> terminal evidence', async () => {
  let output = '';
  const runtime = await open({
    onOutput: (_, __, text) => {
      output += text;
    },
  });
  try {
    runtime.registerHuman('human');
    const run = queued(runtime, 'secret');
    const stream = runtime.events.subscribe(run.id, 0);
    expect(stream.snapshot.status).toBe('queued');
    const completion = runtime.run(run.id);
    const sequences: number[] = [];
    while (sequences.length < 5) {
      const event = await stream.events.next();
      expect(event.done).toBe(false);
      sequences.push(event.value.sequence);
    }
    const result = await completion;
    expect(result.status).toBe('passed');
    expect(result.cleanupStatus).toBe('complete');
    expect(sequences).toEqual([1, 2, 3, 4, 5]);
    expect(output).not.toContain('fixture-secret-123456789');
    expect(output).toContain('[REDACTED]');
    const artifacts = runtime.store.db
      .prepare('SELECT digest,size_bytes,relative_path FROM artifacts WHERE run_id=?')
      .all(run.id);
    expect(artifacts).toHaveLength(3);
    expect(
      runtime.store.db.prepare('SELECT * FROM resource_leases WHERE released_at IS NULL').all(),
    ).toHaveLength(0);
    stream.close();
    expect(runtime.events.count).toBe(0);
  } finally {
    await runtime.close();
  }
}, 15000);
it('G11 B explicit nonzero and missing evidence never become passed', async () => {
  const runtime = await open();
  try {
    runtime.registerHuman('human');
    for (const scenario of ['failure', 'no-evidence'] as const) {
      const run = queued(runtime, scenario),
        result = await runtime.run(run.id);
      expect(result.status).toBe(scenario === 'failure' ? 'failed' : 'unknown');
    }
  } finally {
    await runtime.close();
  }
}, 15000);
it('G11 ENOSPC injection cancels a real owned Job and persists uncertainty', async () => {
  const runtime = await open({
    writeLog: () => {
      throw Object.assign(Error('injected ENOSPC'), { code: 'ENOSPC' });
    },
  });
  try {
    runtime.registerHuman('human');
    const run = queued(runtime, 'hold');
    const result = await runtime.run(run.id);
    expect(result.status).not.toBe('passed');
    expect(result.result).toMatchObject({ outcome: 'storage-failure' });
  } finally {
    await runtime.close();
  }
}, 10000);
it('G11 two instances cannot acquire the same Windows handle lease', async () => {
  const directory = fs.mkdtempSync(path.join(temporary!, 'instance-'));
  const release = await acquireRuntimeLease(helper!, directory);
  try {
    await expect(acquireRuntimeLease(helper!, directory)).rejects.toThrow('INSTANCE_BUSY');
  } finally {
    await release();
  }
  const second = await acquireRuntimeLease(helper!, directory);
  await second();
});
it('G11 admission refuses insufficient CPU/RAM/disk before creating attempts', async () => {
  expect(fixtureAdmission({ ...budget, availableMemory: 7 * 1024 ** 3 })).toBe('ready');
  expect(fixtureAdmission({ ...budget, availableMemory: 5 * 1024 ** 3 })).toBe('memory');
  expect(fixtureAdmission({ ...budget, availableMemory: 2 * 1024 ** 3 })).toBe('memory');
  expect(fixtureAdmission({ ...budget, cpuBusy: 0.9 })).toBe('cpu');
  expect(fixtureAdmission({ ...budget, freeDisk: 5 * 1024 ** 3 })).toBe('disk');
  const runtime = await open({ metrics: () => ({ ...budget, availableMemory: 2 * 1024 ** 3 }) });
  try {
    runtime.registerHuman('human');
    const run = queued(runtime);
    expect(() => runtime.run(run.id)).toThrow('RESOURCE_UNAVAILABLE');
    expect(runtime.store.db.prepare('SELECT * FROM attempts').all()).toHaveLength(0);
  } finally {
    await runtime.close();
  }
});
it('G11 E snapshot/live handoff, client limits, slow consumer and bounded replay', async () => {
  const runtime = await open();
  try {
    runtime.registerHuman('human');
    const run = queued(runtime);
    const clients = Array.from({ length: 5 }, () =>
      runtime.events.subscribe(run.id, run.lastSequence),
    );
    expect(() => runtime.events.subscribe(run.id, 0)).toThrow('SSE_LIMIT');
    expect(() => runtime.events.subscribe(run.id, 999)).toThrow();
    const slow = clients[0]!;
    for (let i = 0; i < 600; i++) {
      const seq = runtime.store.snapshot(run.id).lastSequence + 1;
      runtime.store.db
        .prepare('INSERT INTO run_events VALUES(?,?,?,?,?,?,?)')
        .run(
          run.id,
          seq,
          1,
          null,
          'run.cancelRequested',
          new Date().toISOString(),
          JSON.stringify({ reason: 'x'.repeat(2000) }),
        );
      runtime.events.publish(runtime.store.events(run.id, seq - 1, 1)[0]!);
    }
    await expect(slow.events.next()).rejects.toThrow('SNAPSHOT_REQUIRED');
    expect(runtime.events.count).toBe(0);
    const recovered = runtime.events.subscribe(run.id, runtime.store.snapshot(run.id).lastSequence);
    expect(recovered.snapshot.lastSequence).toBe(601);
    recovered.close();
    expect(() => runtime.events.subscribe(run.id, 602)).toThrow('SNAPSHOT_REQUIRED');
  } finally {
    await runtime.close();
  }
});
