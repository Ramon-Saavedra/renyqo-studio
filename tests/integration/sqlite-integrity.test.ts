import { it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from '../../packages/platform-node/node_modules/better-sqlite3';
import { migrateFresh, readMigration } from '../../packages/platform-node/src/sqlite.js';
const root = process.env.STUDIO_TEST_TMP;
if (!root || !path.isAbsolute(root) || !root.includes('RenyqoStudio'))
  throw Error('Private STUDIO_TEST_TMP required');
const migrations = fs.mkdtempSync(path.join(root, 'm01-source-'));
fs.copyFileSync(
  path.resolve('migrations/0001-execution-spine.sql'),
  path.join(migrations, '0001-execution-spine.sql'),
);
fs.writeFileSync(
  path.join(migrations, 'manifest.json'),
  JSON.stringify([
    JSON.parse(fs.readFileSync(path.resolve('migrations/manifest.json'), 'utf8'))[0],
  ]),
);
it('G10 DB-09 fresh, reopen, drift, future schema and SQL rollback', () => {
  const dir = fs.mkdtempSync(path.join(root, 'm01-'));
  const file = path.join(dir, 'studio.db');
  migrateFresh(file, migrations);
  migrateFresh(file, migrations);
  const db = new Database(file);
  db.pragma('foreign_keys=ON');
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(
    (db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table'").get() as { n: number })
      .n,
  ).toBe(7);
  expect(() => db.prepare('UPDATE schema_migrations SET sha256=?').run('a'.repeat(64))).toThrow();
  db.pragma('user_version=2');
  db.close();
  expect(() => migrateFresh(file, migrations)).toThrow('Unknown database schema');
  const bad = path.join(dir, 'migrations');
  fs.mkdirSync(bad);
  fs.copyFileSync(path.join(migrations, 'manifest.json'), path.join(bad, 'manifest.json'));
  fs.copyFileSync(
    path.join(migrations, '0001-execution-spine.sql'),
    path.join(bad, '0001-execution-spine.sql'),
  );
  fs.appendFileSync(path.join(bad, '0001-execution-spine.sql'), '-- drift');
  expect(() => readMigration(bad)).toThrow('checksum');
  const fresh = new Database(path.join(dir, 'rollback.db'));
  fresh.pragma('foreign_keys=ON');
  expect(() =>
    fresh.transaction(() => {
      fresh.exec(readMigration(migrations).sql);
      fresh.exec('INSERT INTO absent VALUES(1)');
    })(),
  ).toThrow();
  expect(fresh.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()).toEqual([]);
  fresh.close();
});

it('G10 DB-09 migration failure rolls back bootstrap and releases its own lock', () => {
  const dir = fs.mkdtempSync(path.join(root!, 'rollback-runner-'));
  const bad = path.join(dir, 'migrations');
  fs.mkdirSync(bad);
  const sql = readMigration(migrations).sql + 'INSERT INTO missing_table VALUES(1);\n';
  fs.writeFileSync(path.join(bad, '0001-execution-spine.sql'), sql);
  fs.writeFileSync(
    path.join(bad, 'manifest.json'),
    JSON.stringify([
      {
        version: 1,
        file: '0001-execution-spine.sql',
        sha256: createHash('sha256').update(sql).digest('hex'),
      },
    ]),
  );
  const file = path.join(dir, 'rollback.db');
  expect(() => migrateFresh(file, bad)).toThrow();
  expect(fs.existsSync(file + '.migration-lock')).toBe(false);
  const db = new Database(file);
  expect(db.pragma('user_version', { simple: true })).toBe(0);
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()).toEqual([]);
  db.close();
});
it('G10 DB-09 rejects physical schema drift, duplicate manifests and concurrent owner', () => {
  const dir = fs.mkdtempSync(path.join(root!, 'schema-drift-'));
  const file = path.join(dir, 'studio.db');
  migrateFresh(file, migrations);
  const db = new Database(file);
  db.exec('DROP TRIGGER approval_human');
  db.close();
  expect(() => migrateFresh(file, migrations)).toThrow('Physical schema drift');
  const lock = path.join(dir, 'locked.db.migration-lock');
  fs.writeFileSync(lock, 'existing-owner');
  expect(() => migrateFresh(path.join(dir, 'locked.db'), migrations)).toThrow();
  expect(fs.readFileSync(lock, 'utf8')).toBe('existing-owner');
  const bad = path.join(dir, 'duplicate');
  fs.mkdirSync(bad);
  fs.writeFileSync(
    path.join(bad, 'manifest.json'),
    JSON.stringify([readMigration(migrations).entry, readMigration(migrations).entry]),
  );
  expect(() => readMigration(bad)).toThrow();
});
