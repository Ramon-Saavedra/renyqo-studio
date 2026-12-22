import { it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../../packages/engine/src/index.js';
import { migrateOwned } from '../../packages/platform-node/src/migrate.js';
import { ExecutionStore } from '../../packages/platform-node/src/execution-store.js';
import { LocalSession } from '../../apps/runner/src/local-session.js';
import { superviseFixture } from '../../packages/platform-node/src/supervisor.js';
const temporary = process.env.STUDIO_TEST_TMP,
  helper = process.env.STUDIO_JOB_MANIFEST;
if (!temporary || !helper) throw Error('Private fixture configuration required');
const context = {
  installationId: 'test',
  helperSha256: 'a'.repeat(64),
  fixtureSha256: 'b'.repeat(64),
};
async function store() {
  const directory = fs.mkdtempSync(path.join(temporary!, 'negative-ledger-')),
    file = path.join(directory, 'studio.db');
  await migrateOwned(file, path.resolve('migrations'));
  const writer = new ExecutionStore(file, 'test', 'epoch', () => {});
  writer.registerHuman('human');
  return { writer, directory };
}
it('sealed context fingerprints are independent of object key order', () => {
  expect(canonicalJson({ a: 1, b: { c: 2, d: 3 } })).toBe(
    canonicalJson({ b: { d: 3, c: 2 }, a: 1 }),
  );
  expect(() => canonicalJson({ a: undefined })).toThrow();
});
it('SEC-04 expiry and revocation are revalidated before launch', async () => {
  const { writer, directory } = await store();
  try {
    const plan = writer.seal('human', 'success', context),
      approval = writer.approve('human', plan.id, plan.digest),
      run = writer.enqueue('human', plan.id, plan.digest, approval, 'expires');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.parse(plan.expiresAt) + 1));
    expect(() => writer.activate(run.id, context, path.join(directory, 'expired'))).toThrow(
      'PLAN_STALE',
    );
    vi.useRealTimers();
    writer.db
      .prepare("UPDATE principals SET revoked_at=? WHERE id='human'")
      .run(new Date().toISOString());
    expect(() => writer.activate(run.id, context, path.join(directory, 'revoked'))).toThrow(
      'FORBIDDEN',
    );
    expect(writer.db.prepare('SELECT * FROM attempts').all()).toHaveLength(0);
  } finally {
    vi.useRealTimers();
    writer.close();
  }
});
it('SEC-08 pending queue is bounded and idempotent retry still works at capacity', async () => {
  const { writer } = await store();
  try {
    const plan = writer.seal('human', 'success', context),
      approval = writer.approve('human', plan.id, plan.digest);
    const first = writer.enqueue('human', plan.id, plan.digest, approval, 'key-0');
    for (let i = 1; i < 100; i++)
      writer.enqueue('human', plan.id, plan.digest, approval, 'key-' + i);
    expect(() => writer.enqueue('human', plan.id, plan.digest, approval, 'overflow')).toThrow(
      'QUEUE_FULL',
    );
    expect(writer.enqueue('human', plan.id, plan.digest, approval, 'key-0').id).toBe(first.id);
    expect(
      writer.db.prepare("SELECT count(*) count FROM runs WHERE status='queued'").get(),
    ).toEqual({ count: 100 });
  } finally {
    writer.close();
  }
});
it('SEC-08 per-session writes are rate limited before effects', () => {
  let now = 0;
  const sessions = new LocalSession('http://127.0.0.1:12345', () => now),
    session = sessions.exchange(sessions.bootstrap(), 'human'),
    cookie = sessions.cookie(session);
  for (let i = 0; i < 10; i++) sessions.authenticate(cookie, session.csrf, true);
  expect(() => sessions.authenticate(cookie, session.csrf, true)).toThrow('RATE_LIMITED');
  now = 60000;
  expect(sessions.authenticate(cookie, session.csrf, true).id).toBe(session.id);
  sessions.close();
});
it('REL-03 cancellation before resume executes no root code and closes containment', async () => {
  const directory = fs.mkdtempSync(path.join(temporary!, 'cancel-suspended-')),
    fixture = path.join(directory, 'fixture.cjs');
  fs.copyFileSync('packages/platform-node/src/execution-fixture.cjs', fixture);
  const job = superviseFixture({
    node: process.execPath,
    helperManifest: helper!,
    directory,
    fixture,
    scenario: 'success',
    epoch: 'test',
    deadlineMs: 5000,
    identified: () => {},
    output: () => {},
  });
  job.cancel();
  const result = await job.done;
  expect(result).toMatchObject({ reason: 'cancel', treeEmpty: true, streamsClosed: true });
  expect(fs.existsSync(path.join(directory, 'tree.json'))).toBe(false);
}, 10000);
