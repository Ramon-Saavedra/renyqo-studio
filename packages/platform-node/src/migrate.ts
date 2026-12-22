import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { readMigrations } from './sqlite.js';
import { assertPrivateDatabaseFile } from './database-path.js';
function check(db: Database.Database): void {
  const foreign = db.pragma('foreign_key_check');
  if (
    !Array.isArray(foreign) ||
    foreign.length ||
    db.pragma('integrity_check', { simple: true }) !== 'ok'
  )
    throw Error('Database integrity failure');
}
function schema(db: Database.Database): string {
  return JSON.stringify(
    db
      .prepare(
        "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
      )
      .all(),
  );
}
function contentDigest(db: Database.Database): string {
  const digest = createHash('sha256');
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as { name: string }[];
  for (const { name } of tables) {
    const quoted = '"' + name.replaceAll('"', '""') + '"';
    const columns = db.prepare('PRAGMA table_info(' + quoted + ')').all() as {
      name: string;
      pk: number;
    }[];
    const order = columns
      .filter((column) => column.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map((column) => '"' + column.name.replaceAll('"', '""') + '"')
      .join(',');
    digest.update(name + '\n');
    for (const row of db
      .prepare('SELECT * FROM ' + quoted + (order ? ' ORDER BY ' + order : ''))
      .iterate())
      digest.update(JSON.stringify(row) + '\n');
  }
  return digest.digest('hex');
}
export async function migrateOwned(databaseFile: string, migrationsRoot: string): Promise<void> {
  const paths = assertPrivateDatabaseFile(databaseFile);
  const migrations = readMigrations(migrationsRoot);
  if (migrations.length !== 2) throw Error('M02 is required');
  const lock = databaseFile + '.migration-lock',
    fd = fs.openSync(lock, 'wx', 0o600);
  let db: Database.Database | undefined;
  try {
    db = new Database(databaseFile);
    db.pragma('foreign_keys=ON');
    db.pragma('synchronous=FULL');
    db.pragma('busy_timeout=1000');
    const version = db.pragma('user_version', { simple: true });
    if (typeof version !== 'number' || version < 0 || version > 2)
      throw Error('Unknown schema version');
    const expected = new Database(':memory:');
    try {
      for (const migration of migrations.slice(0, version)) expected.exec(migration.sql);
      if (schema(expected) !== schema(db)) throw Error('Physical schema drift');
    } finally {
      expected.close();
    }
    if (version > 0) {
      const records = db
        .prepare('SELECT version,sha256 FROM schema_migrations ORDER BY version')
        .all() as { version: number; sha256: string }[];
      if (
        records.length !== version ||
        records.some(
          (row, index) =>
            row.version !== index + 1 || row.sha256 !== migrations[index]?.entry.sha256,
        )
      )
        throw Error('Historical migration drift');
      check(db);
    }
    if (version > 0 && version < 2) {
      if (db.prepare("SELECT id FROM attempts WHERE status='running' LIMIT 1").get())
        throw Error('Active attempt blocks migration');
      const beforeDigest = contentDigest(db);
      const stats = fs.statfsSync(paths.root),
        free = Number(stats.bavail) * Number(stats.bsize),
        capacity = Number(stats.blocks) * Number(stats.bsize);
      const bytes = fs.statSync(databaseFile).size;
      if (free - bytes * 3 < Math.max(20 * 1024 ** 3, capacity * 0.1))
        throw Error('Insufficient migration reserve');
      const backups = path.join(paths.root, 'backups');
      fs.mkdirSync(backups, { recursive: true });
      if (fs.lstatSync(backups).isSymbolicLink()) throw Error('Linked backup root');
      const destination = path.join(backups, randomUUID() + '.db');
      await db.backup(destination);
      const restored = new Database(destination, { readonly: true });
      try {
        restored.pragma('foreign_keys=ON');
        check(restored);
        if (
          contentDigest(restored) !== beforeDigest ||
          schema(restored) !== schema(db) ||
          restored.pragma('user_version', { simple: true }) !== version
        )
          throw Error('Backup verification failed');
      } finally {
        restored.close();
      }
      const backupHash = createHash('sha256');
      for await (const chunk of fs.createReadStream(destination, { highWaterMark: 65536 }))
        backupHash.update(chunk);
      fs.writeFileSync(
        destination + '.json',
        JSON.stringify({
          schemaVersion: version,
          source: databaseFile,
          sha256: backupHash.digest('hex'),
          verified: true,
          contentSha256: beforeDigest,
          createdAt: new Date().toISOString(),
        }),
        { flag: 'wx', mode: 0o600 },
      );
    }
    const connection = db;
    connection
      .transaction(() => {
        for (const migration of migrations.slice(version)) {
          connection.exec(migration.sql);
          check(connection);
          connection
            .prepare('INSERT INTO schema_migrations VALUES(?,?,?)')
            .run(migration.entry.version, migration.entry.sha256, new Date().toISOString());
          connection.pragma('user_version=' + migration.entry.version);
        }
      })
      .immediate();
    check(db);
    db.pragma('journal_mode=WAL');
  } finally {
    db?.close();
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}
