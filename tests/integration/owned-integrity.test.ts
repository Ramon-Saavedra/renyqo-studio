import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import Database from '../../packages/platform-node/node_modules/better-sqlite3';
import { migrateOwned } from '../../packages/platform-node/src/migrate.js';
import { readMigrations, migrateFresh } from '../../packages/platform-node/src/sqlite.js';
const tmp = process.env.STUDIO_TEST_TMP;
if (!tmp) throw Error('Private tmp required');
const source = path.resolve('migrations');
function insert(db: Database.Database, table: string, row: Record<string, unknown>) {
  const keys = Object.keys(row);
  db.prepare(
    `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
  ).run(...Object.values(row));
}
async function fixture() {
  const dir = fs.mkdtempSync(path.join(tmp!, 'owned-constraints-')),
    file = path.join(dir, 'studio.db');
  await migrateOwned(file, source);
  const db = new Database(file);
  db.pragma('foreign_keys=ON');
  const digest = 'a'.repeat(64),
    at = '2026-12-21T00:00:00.000Z';
  insert(db, 'principals', { id: 'h', kind: 'human', scopes_json: '[]' });
  insert(db, 'plans', {
    id: 'p',
    plan_digest: digest,
    context_digest: digest,
    scope_digest: digest,
    policy_version: 1,
    risk: 'safe-local',
    check_id: 'fixture',
    check_version: 1,
    parameters_digest: digest,
    definition_json: '{}',
    context_json: '{}',
    parameters_json: '{}',
    scope_json: '[]',
    created_at: at,
    expires_at: '2026-12-21T01:00:00.000Z',
  });
  for (const id of ['r1', 'r2']) {
    insert(db, 'runs', {
      id,
      plan_id: 'p',
      plan_digest: digest,
      context_digest: digest,
      scope_digest: digest,
      risk: 'safe-local',
      check_id: 'fixture',
      check_version: 1,
      parameters_digest: digest,
      initiator_id: 'h',
      action: 'execute',
      idempotency_key: id,
      request_digest: digest,
      status: 'running',
      cleanup_status: 'pending',
      created_at: at,
      acceptance_json: '{}',
    });
    insert(db, 'attempts', {
      id: 'a' + id,
      run_id: id,
      plan_id: 'p',
      step_key: 'only',
      check_id: 'fixture',
      check_version: 1,
      parameters_digest: digest,
      ordinal: 1,
      status: 'running',
      started_at: at,
      start_fingerprint: digest,
    });
  }
  return { db, dir, file, at };
}
it('G11 DB-05 ownership and lease conflicts retain expired holders', async () => {
  const { db, at } = await fixture();
  try {
    insert(db, 'managed_resources', {
      id: 'resource',
      installation_id: 'installation',
      run_id: 'r1',
      attempt_id: 'ar1',
      adapter_id: 'fixture',
      adapter_version: 1,
      kind: 'process',
      creator: 'h',
      state: 'planned',
      disposable_class: 'owned',
      created_at: at,
      identity_json: '{}',
      policy_version: 1,
    });
    const intent = {
      id: 'intent',
      resource_id: 'resource',
      installation_id: 'installation',
      run_id: 'r1',
      attempt_id: 'ar1',
      operation: 'create',
      expected_json: '{}',
      requested_at: at,
    };
    insert(db, 'resource_intents', intent);
    expect(() =>
      insert(db, 'resource_intents', { ...intent, id: 'foreign', run_id: 'r2', attempt_id: 'ar2' }),
    ).toThrow();
    db.prepare("INSERT INTO lock_resources(id) VALUES('serial')").run();
    const lease = {
      id: 'lease',
      lock_id: 'serial',
      resource_id: 'resource',
      installation_id: 'installation',
      run_id: 'r1',
      attempt_id: 'ar1',
      mode: 'exclusive',
      supervisor_epoch: 'epoch',
      fencing_token: 1,
      acquired_at: at,
      expires_at: '2026-12-21T00:00:01.000Z',
    };
    insert(db, 'resource_leases', lease);
    expect(() =>
      insert(db, 'resource_leases', { ...lease, id: 'contender', fencing_token: 2 }),
    ).toThrow('lease conflict');
    expect(() =>
      db.prepare("UPDATE resource_leases SET run_id='r2' WHERE id='lease'").run(),
    ).toThrow();
    db.prepare(
      "UPDATE resource_leases SET released_at=?,release_reason='verified absent' WHERE id='lease'",
    ).run('2026-12-21T00:00:02.000Z');
    expect(() => insert(db, 'resource_leases', { ...lease, id: 'reused-token' })).toThrow();
    insert(db, 'resource_leases', { ...lease, id: 'next', fencing_token: 2 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
it('G11 DB-07 artifact ownership and availability history are immutable', async () => {
  const { db, at } = await fixture();
  try {
    const artifact = {
      id: 'artifact',
      run_id: 'r1',
      attempt_id: 'ar1',
      root_id: 'logs',
      relative_path: 'owned/log.txt',
      digest: 'b'.repeat(64),
      size_bytes: 1,
      kind: 'log',
      redaction_status: 'verified',
      retention_class: 'protected',
      created_at: at,
    };
    expect(() => insert(db, 'artifacts', { ...artifact, attempt_id: 'ar2' })).toThrow();
    insert(db, 'artifacts', artifact);
    expect(() => db.prepare('UPDATE artifacts SET digest=?').run('c'.repeat(64))).toThrow();
    expect(() => db.prepare('DELETE FROM artifacts').run()).toThrow();
    insert(db, 'artifact_availability', {
      artifact_id: 'artifact',
      sequence: 1,
      state: 'available',
      checked_at: at,
      reason: 'verified',
    });
    expect(() =>
      insert(db, 'artifact_availability', {
        artifact_id: 'artifact',
        sequence: 3,
        state: 'missing',
        checked_at: at,
        reason: 'gap',
      }),
    ).toThrow();
    expect(() => db.prepare('DELETE FROM artifact_availability').run()).toThrow();
  } finally {
    db.close();
  }
});
it('G11 DB-09 M02 failure leaves M01 history and version intact', async () => {
  const dir = fs.mkdtempSync(path.join(tmp!, 'm02-rollback-')),
    legacy = path.join(dir, 'legacy'),
    bad = path.join(dir, 'bad');
  fs.mkdirSync(legacy);
  fs.mkdirSync(bad);
  const migrations = readMigrations(source),
    first = migrations[0]!,
    second = migrations[1]!;
  fs.writeFileSync(path.join(legacy, 'manifest.json'), JSON.stringify([first.entry]));
  fs.writeFileSync(path.join(legacy, first.entry.file), first.sql);
  const sql = second.sql + 'INSERT INTO missing_table VALUES(1);\n';
  fs.writeFileSync(path.join(bad, first.entry.file), first.sql);
  fs.writeFileSync(path.join(bad, second.entry.file), sql);
  fs.writeFileSync(
    path.join(bad, 'manifest.json'),
    JSON.stringify([
      first.entry,
      { ...second.entry, sha256: createHash('sha256').update(sql).digest('hex') },
    ]),
  );
  const file = path.join(dir, 'studio.db');
  migrateFresh(file, legacy);
  await expect(migrateOwned(file, bad)).rejects.toThrow();
  const db = new Database(file);
  try {
    expect(db.pragma('user_version', { simple: true })).toBe(1);
    expect(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table'").get()).toEqual({
      n: 7,
    });
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  } finally {
    db.close();
  }
});
