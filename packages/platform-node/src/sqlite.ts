import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { assertPrivateDatabaseFile } from './database-path.js';
export interface Migration {
  readonly version: number;
  readonly file: string;
  readonly sha256: string;
}
export function readMigrations(root: string): { entry: Migration; sql: string }[] {
  const manifest: unknown = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  if (!Array.isArray(manifest) || manifest.length < 1 || manifest.length > 2)
    throw Error('Only M01/M02 are supported');
  const names = ['0001-execution-spine.sql', '0002-owned-execution.sql'];
  if (
    fs.readdirSync(root).sort().join(',') !==
    [...names.slice(0, manifest.length), 'manifest.json'].sort().join(',')
  )
    throw Error('Unexpected migration files');
  return manifest.map((value: unknown, index: number) => {
    if (!value || typeof value !== 'object') throw Error('Invalid migration manifest');
    const entry = value as Migration;
    if (
      entry.version !== index + 1 ||
      entry.file !== names[index] ||
      !/^[a-f0-9]{64}$/.test(entry.sha256) ||
      Object.keys(entry).sort().join(',') !== 'file,sha256,version'
    )
      throw Error('Invalid migration manifest');
    const bytes = fs.readFileSync(path.join(root, entry.file));
    if (bytes.includes(13) || bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191])))
      throw Error('SQL encoding mismatch');
    if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
      throw Error('Migration checksum mismatch');
    return { entry, sql: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  });
}
export function readMigration(root: string): { entry: Migration; sql: string } {
  return readMigrations(root)[0]!;
}

function integrity(db: Database.Database): void {
  const violations = db.pragma('foreign_key_check');
  if (
    !Array.isArray(violations) ||
    violations.length !== 0 ||
    db.pragma('integrity_check', { simple: true }) !== 'ok'
  )
    throw Error('Database integrity failure');
}
/** Caller must provide a private, quiescent database. This foundation only bootstraps empty databases. */
export function migrateFresh(databaseFile: string, migrationsRoot: string): void {
  assertPrivateDatabaseFile(databaseFile);
  const { entry, sql } = readMigration(migrationsRoot);
  const lock = databaseFile + '.migration-lock';
  const fd = fs.openSync(lock, 'wx', 0o600);
  let db: Database.Database | undefined;
  try {
    db = new Database(databaseFile);
    db.pragma('foreign_keys=ON');
    db.pragma('busy_timeout=1000');
    db.pragma('synchronous=FULL');
    if (db.pragma('foreign_keys', { simple: true }) !== 1) throw Error('Foreign keys unavailable');
    const connection = db;
    connection
      .transaction(() => {
        const version = connection.pragma('user_version', { simple: true });
        const tables = connection
          .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
          .all() as { name: string }[];
        if (tables.length === 0) {
          if (version !== 0) throw Error('Version without schema');
          connection.exec(sql);
          integrity(connection);
          connection
            .prepare('INSERT INTO schema_migrations(version,sha256,applied_at) VALUES(?,?,?)')
            .run(entry.version, entry.sha256, new Date().toISOString());
          connection.pragma('user_version=1');
        } else {
          const expected = [
            'approvals',
            'attempts',
            'plans',
            'principals',
            'run_events',
            'runs',
            'schema_migrations',
          ];
          if (
            version !== 1 ||
            tables
              .map((t) => t.name)
              .sort()
              .join(',') !== expected.join(',')
          )
            throw Error('Unknown database schema');
          const rows = connection
            .prepare('SELECT version,sha256 FROM schema_migrations ORDER BY version')
            .all() as { version: number; sha256: string }[];
          if (rows.length !== 1 || rows[0]?.version !== 1 || rows[0]?.sha256 !== entry.sha256)
            throw Error('Historical migration drift');
          const schemaQuery =
            "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name";
          const expectedDb = new Database(':memory:');
          try {
            expectedDb.exec(sql);
            if (
              JSON.stringify(connection.prepare(schemaQuery).all()) !==
              JSON.stringify(expectedDb.prepare(schemaQuery).all())
            )
              throw Error('Physical schema drift');
          } finally {
            expectedDb.close();
          }
          integrity(connection);
        }
      })
      .immediate();
    db.pragma('journal_mode=WAL');
  } finally {
    db?.close();
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}
