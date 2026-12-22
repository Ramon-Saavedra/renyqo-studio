import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { EmergencyJournal } from '../../packages/platform-node/src/emergency-journal.js';
import { assertPrivateDatabaseFile } from '../../packages/platform-node/src/database-path.js';
import { LocalSession } from '../../apps/runner/src/local-session.js';
const temporary = process.env.STUDIO_TEST_TMP;
if (!temporary) throw Error('Private fixture configuration required');
it('RES-09 emergency reserve is preallocated, bounded and owned; read does not require full-file allocation', () => {
  const directory = fs.mkdtempSync(path.join(temporary!, 'emergency-')),
    file = path.join(directory, 'emergency.bin');
  let journal = new EmergencyJournal(file, 'owner');
  expect(fs.statSync(file).size).toBe(16 * 1024 ** 2);
  journal.record('log-write-failure', 'run');
  expect(journal.read()).toMatchObject({ code: 'log-write-failure', runId: 'run' });
  journal.close();
  expect(() => new EmergencyJournal(file, 'foreign')).toThrow('ownership mismatch');
  journal = new EmergencyJournal(file, 'owner');
  expect(journal.read()).toMatchObject({ code: 'log-write-failure' });
  journal.close();
});
it('SEC-05 SQLite sidecar symlinks are denied before opening a database', () => {
  const directory = fs.mkdtempSync(path.join(temporary!, 'sidecar-')),
    file = path.join(directory, 'studio.db'),
    target = path.join(directory, 'target.db');
  fs.writeFileSync(target, 'protected');
  fs.linkSync(target, file + '-wal');
  expect(() => assertPrivateDatabaseFile(file)).toThrow('Linked or nonregular database denied');
  expect(fs.readFileSync(target, 'utf8')).toBe('protected');
});
it('SEC-02 server heartbeat checks cannot extend an idle session', () => {
  let now = 0;
  const sessions = new LocalSession('http://127.0.0.1:12345', () => now),
    session = sessions.exchange(sessions.bootstrap(), 'human'),
    cookie = sessions.cookie(session);
  now = 60000;
  sessions.authenticate(cookie, undefined, false, false);
  now = 30 * 60 * 1000;
  expect(() => sessions.authenticate(cookie, undefined, false, false)).toThrow('AUTH_REQUIRED');
});
