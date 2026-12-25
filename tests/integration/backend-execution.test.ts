import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { backendFixture } from '../helpers/backend-fixture.mjs';

it('G12 runs the real formatter in an owned Job through the existing durable engine with complete evidence', async () => {
  const fixture = await backendFixture();
  const runtime = await fixture.open();
  try {
    runtime.registerHuman('fixture-human');
    const plan = await runtime.sealBackend('fixture-human');
    expect(plan.risk).toBe('safe-local');
    const approval = runtime.store.approve('fixture-human', plan.id, plan.digest);
    const run = runtime.store.enqueue(
      'fixture-human',
      plan.id,
      plan.digest,
      approval,
      'format-success',
    );
    await runtime.prepare(run.id);
    const result = await runtime.run(run.id);
    expect(result.status, JSON.stringify(result)).toBe('passed');
    expect(result.cleanupStatus).toBe('complete');
    expect(result.result).toMatchObject({
      accepted: true,
      outcome: 'format-clean',
      evidenceComplete: true,
      result: {
        adapter: 'be.format.file@1',
        exitCode: 0,
        scope: ['src/main.ts'],
        resourcePolicy: { enforcedJobMemoryBytes: 512 * 1024 ** 2 },
      },
    });
    expect(fs.readFileSync(path.join(fixture.directory, 'src/main.ts'), 'utf8')).toBe(
      'export const answer = 42;\n',
    );
    const leases = runtime.store.db.prepare('SELECT mode,released_at FROM resource_leases').all();
    expect(leases).toHaveLength(4);
    expect(
      leases.every((lease: { released_at: string | null }) => lease.released_at !== null),
    ).toBe(true);
    expect(runtime.store.db.prepare('SELECT count(*) n FROM artifacts').get()).toMatchObject({
      n: 4,
    });
  } finally {
    await runtime.close();
  }
}, 30000);

it('G12 persists a genuine formatting difference without writing the fixture target or claiming acceptance', async () => {
  const fixture = await backendFixture();
  const target = path.join(fixture.directory, 'src/main.ts');
  const original = 'export const answer={x:1}\n';
  fs.writeFileSync(target, original);
  const runtime = await fixture.open();
  try {
    runtime.registerHuman('fixture-human');
    const plan = await runtime.sealBackend('fixture-human');
    const approval = runtime.store.approve('fixture-human', plan.id, plan.digest);
    const run = runtime.store.enqueue(
      'fixture-human',
      plan.id,
      plan.digest,
      approval,
      'format-failure',
    );
    await runtime.prepare(run.id);
    const result = await runtime.run(run.id);
    expect(result.status, JSON.stringify(result)).toBe('failed');
    expect(result.result).toMatchObject({
      accepted: false,
      outcome: 'format-difference',
      evidenceComplete: true,
    });
    expect(result.cleanupStatus).toBe('complete');
    expect(fs.readFileSync(target, 'utf8')).toBe(original);
  } finally {
    await runtime.close();
  }
}, 30000);
