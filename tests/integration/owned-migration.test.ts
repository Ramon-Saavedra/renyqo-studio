import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from '../../packages/platform-node/node_modules/better-sqlite3';
import { migrateOwned } from '../../packages/platform-node/src/migrate.js';
import { readMigrations, migrateFresh } from '../../packages/platform-node/src/sqlite.js';
const temporary = process.env.STUDIO_TEST_TMP;
if (!temporary) throw Error('Private tmp required');
const source = path.resolve('migrations');
it('G11 M02 fresh fourteen STRICT tables and idempotent reopen', async () => {
  const dir = fs.mkdtempSync(path.join(temporary, 'm02-fresh-')),
    file = path.join(dir, 'studio.db');
  await migrateOwned(file, source);
  await migrateOwned(file, source);
  const db = new Database(file);
  expect(db.pragma('user_version', { simple: true })).toBe(2);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  expect(db.pragma('foreign_key_check')).toEqual([]);
  const tables = db
    .prepare("SELECT name,strict FROM pragma_table_list WHERE name NOT LIKE 'sqlite_%'")
    .all() as { name: string; strict: number }[];
  expect(tables).toHaveLength(14);
  expect(tables.every((row) => row.strict === 1)).toBe(true);
  db.close();
});
it('G11 M01 upgrade creates verified backup and preserves immutable history', async () => {
  const dir = fs.mkdtempSync(path.join(temporary, 'm02-upgrade-')),
    legacy = path.join(dir, 'legacy');
  fs.mkdirSync(legacy);
  const first = readMigrations(source)[0]!;
  fs.writeFileSync(path.join(legacy, 'manifest.json'), JSON.stringify([first.entry]));
  fs.writeFileSync(path.join(legacy, first.entry.file), first.sql);
  const file = path.join(dir, 'studio.db');
  migrateFresh(file, legacy);
  const before = new Database(file);
  before.prepare("INSERT INTO principals VALUES('human','human','[]',NULL)").run();
  before.close();
  await migrateOwned(file, source);
  const db = new Database(file);
  expect(db.prepare('SELECT id FROM principals').all()).toEqual([{ id: 'human' }]);
  expect(db.prepare('SELECT sha256 FROM schema_migrations WHERE version=1').get()).toEqual({
    sha256: first.entry.sha256,
  });
  db.close();
  const backups = path.resolve(temporary, '../backups');
  const receipts = fs
    .readdirSync(backups)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(fs.readFileSync(path.join(backups, name), 'utf8')));
  expect(
    receipts.some(
      (receipt) => receipt.source === file && receipt.verified && receipt.schemaVersion === 1,
    ),
  ).toBe(true);
});
