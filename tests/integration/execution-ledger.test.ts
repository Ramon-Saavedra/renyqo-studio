import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { migrateOwned } from '../../packages/platform-node/src/migrate.js';
import { ExecutionStore } from '../../packages/platform-node/src/execution-store.js';
import type { RunEvent } from '../../packages/contracts/src/index.js';
const tmp = process.env.STUDIO_TEST_TMP;
if (!tmp) throw Error('Private tmp required');
const context = {
  installationId: 'test-installation',
  helperSha256: 'a'.repeat(64),
  fixtureSha256: 'b'.repeat(64),
};
async function fixture() {
  const dir = fs.mkdtempSync(path.join(tmp!, 'ledger-')),
    file = path.join(dir, 'studio.db');
  await migrateOwned(file, path.resolve('migrations'));
  let fail = false;
  const events: RunEvent[] = [];
  const store = new ExecutionStore(
    file,
    context.installationId,
    'epoch',
    (event) => {
      expect(store.snapshot(event.runId).lastSequence).toBeGreaterThanOrEqual(event.sequence);
      events.push(event);
    },
    () => {
      if (fail) throw Error('injected before commit');
    },
  );
  store.registerHuman('human');
  return {
    dir,
    file,
    store,
    events,
    setFail: (value: boolean) => {
      fail = value;
    },
  };
}
it('G11 DB-01/02/03/07 exact approval, idempotency, durable events and terminal immutability', async () => {
  const { store, dir, events } = await fixture();
  try {
    const plan = store.seal('human', 'success', context),
      other = store.seal('human', 'failure', context),
      approval = store.approve('human', plan.id, plan.digest);
    expect(() => store.enqueue('human', other.id, other.digest, approval, 'foreign')).toThrow();
    const run = store.enqueue('human', plan.id, plan.digest, approval, 'same');
    expect(store.enqueue('human', plan.id, plan.digest, approval, 'same').id).toBe(run.id);
    expect(() => store.enqueue('human', other.id, other.digest, approval, 'same')).toThrow(
      'IDEMPOTENCY_CONFLICT',
    );
    const active = store.activate(run.id, context, path.join(dir, 'scratch'));
    store.identify(active, { pid: 123, creation: '123456789', epoch: 'epoch' });
    const result = store.finish(active, {
      status: 'passed',
      exitCode: 0,
      outcome: 'accepted',
      treeEmpty: true,
      streamsClosed: true,
      evidenceComplete: true,
      result: { value: 42 },
    });
    expect(result.status).toBe('passed');
    expect(result.cleanupStatus).toBe('complete');
    expect(events.map((event) => event.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(store.events(run.id, 0)).toHaveLength(5);
    expect(() => store.events(run.id, 6)).toThrow('SNAPSHOT_REQUIRED');
    expect(() =>
      store.db.prepare("UPDATE runs SET status='running',finished_at=NULL WHERE id=?").run(run.id),
    ).toThrow();
    expect(() => store.db.prepare('DELETE FROM run_events').run()).toThrow();
    store.db.prepare("INSERT INTO principals VALUES('agent','agent','[]',NULL)").run();
    expect(() => store.approve('agent', plan.id, plan.digest)).toThrow('FORBIDDEN');
  } finally {
    store.close();
  }
});
it('G11 REL-06 state/event rollback publishes nothing and consumes no durable sequence', async () => {
  const { store, events, setFail } = await fixture();
  try {
    const plan = store.seal('human', 'success', context),
      approval = store.approve('human', plan.id, plan.digest);
    setFail(true);
    expect(() => store.enqueue('human', plan.id, plan.digest, approval, 'failure')).toThrow(
      'injected',
    );
    expect(events).toHaveLength(0);
    expect(store.db.prepare('SELECT * FROM runs').all()).toEqual([]);
    setFail(false);
    expect(store.enqueue('human', plan.id, plan.digest, approval, 'failure').lastSequence).toBe(1);
  } finally {
    store.close();
  }
});
it('G11 DB-05 active lease rolls back second activation and recovery retains ambiguous ownership', async () => {
  const { store, dir } = await fixture();
  try {
    const plan = store.seal('human', 'hold', context),
      approval = store.approve('human', plan.id, plan.digest);
    const first = store.enqueue('human', plan.id, plan.digest, approval, 'first'),
      second = store.enqueue('human', plan.id, plan.digest, approval, 'second');
    store.activate(first.id, context, path.join(dir, 'first'));
    expect(() => store.activate(second.id, context, path.join(dir, 'second'))).toThrow(
      'lease conflict',
    );
    expect(store.snapshot(second.id).status).toBe('queued');
    store.reconcile();
    expect(store.snapshot(first.id).status).toBe('interrupted');
    expect(store.snapshot(first.id).cleanupStatus).toBe('needs-human-review');
    expect(
      store.db.prepare('SELECT * FROM resource_leases WHERE released_at IS NULL').all(),
    ).toHaveLength(1);
  } finally {
    store.close();
  }
});
it('G11 cancellation before launch is terminal and missing evidence never passes', async () => {
  const { store, dir } = await fixture();
  try {
    const plan = store.seal('human', 'success', context),
      approval = store.approve('human', plan.id, plan.digest),
      queued = store.enqueue('human', plan.id, plan.digest, approval, 'queued');
    expect(store.cancel(queued.id).status).toBe('canceled');
    expect(store.snapshot(queued.id).result).toMatchObject({
      accepted: false,
      outcome: 'canceled-before-launch',
    });
    const run = store.enqueue('human', plan.id, plan.digest, approval, 'missing'),
      active = store.activate(run.id, context, path.join(dir, 'missing'));
    expect(
      store.finish(active, {
        status: 'passed',
        exitCode: 0,
        outcome: 'evidence-incomplete',
        treeEmpty: true,
        streamsClosed: true,
        evidenceComplete: false,
        result: {},
      }).status,
    ).toBe('unknown');
  } finally {
    store.close();
  }
});
