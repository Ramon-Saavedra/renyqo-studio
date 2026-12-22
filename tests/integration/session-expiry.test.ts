import { it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { LocalSession } from '../../apps/runner/src/local-session.js';
import { startLocalApi } from '../../apps/runner/src/api/start-local-api.js';
import { FixtureRuntime } from '../../packages/platform-node/src/fixture-runtime.js';
it('SEC02 absolute eight-hour session lifetime expires despite continuous legitimate activity', () => {
  let clock = 0;
  const sessions = new LocalSession('http://127.0.0.1:12345', () => clock),
    actor = sessions.exchange(sessions.bootstrap(), 'human'),
    cookie = sessions.cookie(actor);
  for (let minute = 1; minute < 480; minute++) {
    clock = minute * 60000;
    expect(sessions.authenticate(cookie, undefined, false).principalId).toBe('human');
  }
  clock = 8 * 60 * 60 * 1000;
  expect(() => sessions.authenticate(cookie, undefined, false)).toThrow('AUTH_REQUIRED');
  sessions.close();
});
it('SEC02/REL07 an expired session closes a real HTTP SSE socket on heartbeat without refreshing idle TTL', async () => {
  let clock = 0;
  const directory = fs.mkdtempSync(path.join(process.env.STUDIO_TEST_TMP!, 'sse-expiry-')),
    runtime = await FixtureRuntime.open({
      directory,
      node: process.execPath,
      helperManifest: process.env.STUDIO_JOB_MANIFEST!,
      fixture: path.resolve('packages/platform-node/src/execution-fixture.cjs'),
      installationId: 'sse-expiry-test',
      migrations: path.resolve('migrations'),
    });
  const api = await startLocalApi(runtime, { now: () => clock });
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const bootstrap = await fetch(api.origin + '/api/v1/session/bootstrap', {
      method: 'POST',
      headers: { Origin: api.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 1, bootstrapToken: api.bootstrapToken }),
    });
    expect(bootstrap.status).toBe(200);
    const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0]!;
    await bootstrap.json();
    const principal = (
        runtime.store.db.prepare('SELECT id FROM principals').get() as { id: string }
      ).id,
      plan = runtime.seal(principal, 'success'),
      approval = runtime.store.approve(principal, plan.id, plan.digest),
      run = runtime.store.enqueue(principal, plan.id, plan.digest, approval, crypto.randomUUID());
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const stream = await fetch(api.origin + '/api/v1/runs/' + run.id + '/events?after=0', {
      headers: { Origin: api.origin, Cookie: cookie },
    });
    expect(stream.status).toBe(200);
    reader = stream.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    expect(api.streamCount).toBe(1);
    clock = 30 * 60 * 1000;
    await vi.advanceTimersByTimeAsync(30000);
    expect((await reader.read()).done).toBe(true);
    expect(api.streamCount).toBe(0);
    expect(
      (
        await fetch(api.origin + '/api/v1/session', {
          headers: { Origin: api.origin, Cookie: cookie },
        })
      ).status,
    ).toBe(401);
    expect(runtime.store.db.prepare('SELECT * FROM attempts').all()).toHaveLength(0);
  } finally {
    await reader?.cancel().catch(() => undefined);
    await api.close();
    vi.useRealTimers();
  }
}, 15000);
