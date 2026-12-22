import { it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { LocalSession } from '../../apps/runner/src/local-session.js';
it('SEC-01 rejects alternate/missing/null origins, rebinding hosts and forwarded host', () => {
  const sessions = new LocalSession('http://127.0.0.1:12345');
  const good = {
    host: '127.0.0.1:12345',
    origin: 'http://127.0.0.1:12345',
    fetchSite: 'same-origin',
  };
  sessions.checkBrowser(good, true);
  sessions.checkBrowser({ host: good.host, fetchSite: 'same-origin' }, false);
  for (const invalid of [
    { ...good, host: 'localhost:12345' },
    { ...good, origin: 'null' },
    { ...good, forwardedHost: good.host },
    { ...good, fetchSite: 'cross-site' },
    { ...good, origin: 'http://evil.example' },
    { host: good.host },
  ])
    expect(() => sessions.checkBrowser(invalid, true)).toThrow('ORIGIN_REJECTED');
});
it('SEC-02/03 one-time bootstrap, expiry, CSRF, session revocation and no agent scope input', () => {
  let now = 0;
  const revoked: string[] = [];
  const sessions = new LocalSession(
    'http://127.0.0.1:12345',
    () => now,
    (id) => {
      revoked.push(id);
    },
  );
  const token = sessions.bootstrap(),
    session = sessions.exchange(token, 'human');
  expect(() => sessions.exchange(token, 'human')).toThrow('AUTH_REQUIRED');
  const cookie = sessions.cookie(session);
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('SameSite=Strict');
  expect(sessions.authenticate(cookie, session.csrf, true).principalId).toBe('human');
  expect(() => sessions.authenticate(cookie, 'wrong', true)).toThrow('CSRF_REQUIRED');
  now = 30 * 60 * 1000;
  expect(() => sessions.authenticate(cookie, session.csrf, true)).toThrow('AUTH_REQUIRED');
  expect(revoked).toEqual([createHash('sha256').update(session.id).digest('hex')]);
  const expired = new LocalSession('http://127.0.0.1:12345', () => now),
    old = expired.bootstrap();
  now += 60000;
  expect(() => expired.exchange(old, 'human')).toThrow('AUTH_REQUIRED');
});
it('SEC-02 repeated bootstrap failure closes authentication and restart forgets old cookies', () => {
  const sessions = new LocalSession('http://127.0.0.1:12345'),
    token = sessions.bootstrap();
  for (let i = 0; i < 5; i++)
    expect(() => sessions.exchange('bad', 'human')).toThrow('AUTH_REQUIRED');
  expect(() => sessions.exchange(token, 'human')).toThrow('AUTH_REQUIRED');
  const fresh = new LocalSession('http://127.0.0.1:12345'),
    session = fresh.exchange(fresh.bootstrap(), 'human');
  fresh.close();
  expect(() => fresh.authenticate(fresh.cookie(session), session.csrf, true)).toThrow(
    'AUTH_REQUIRED',
  );
});
