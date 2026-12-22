import { it, expect } from 'vitest';
import http from 'node:http';
import { openLocalApiFixture, authenticateHuman, apiClient } from '../helpers/http-fixture.js';
async function open() {
  const { runtime, api } = await openLocalApiFixture({
    prefix: 'http-limits-',
    installationId: 'limits-test',
    memoryGiB: 2,
  });
  const auth = await authenticateHuman(api);
  return { runtime, api, call: apiClient(api, auth, true), cookie: auth.cookie };
}
it('G11 HTTP admission fails before process effects and five real SSE sockets bound subscriber ownership', async () => {
  const { runtime, api, call, cookie } = await open();
  const readers: http.IncomingMessage[] = [];
  try {
    const plan = (await (
        await call('/plans', { schemaVersion: 1, scenario: 'success' })
      ).json()) as { id: string; digest: string },
      approval = (await (
        await call('/approvals', { schemaVersion: 1, planId: plan.id, planDigest: plan.digest })
      ).json()) as { approvalId: string };
    // Enqueue through trusted composition solely to inspect HTTP transport under a denied admission.
    const principal = (
      runtime.store.db.prepare('SELECT id FROM principals').get() as { id: string }
    ).id;
    const run = runtime.store.enqueue(
      principal,
      plan.id,
      plan.digest,
      approval.approvalId,
      crypto.randomUUID(),
    );
    expect(() => runtime.run(run.id)).toThrow('RESOURCE_UNAVAILABLE');
    expect(runtime.lastAdmission?.reason).toBe('memory');
    expect(runtime.store.db.prepare('SELECT * FROM attempts').all()).toHaveLength(0);
    for (let index = 0; index < 5; index++) {
      const stream = await new Promise<http.IncomingMessage>((resolve, reject) => {
        http
          .get(
            api.origin + '/api/v1/runs/' + run.id + '/events?after=0',
            { agent: false, headers: { Origin: api.origin, Cookie: cookie } },
            resolve,
          )
          .on('error', reject);
      });
      expect(stream.statusCode).toBe(200);
      readers.push(stream);
    }
    expect(api.streamCount).toBe(5);
    expect((await call('/runs/' + run.id + '/events?after=0')).status).toBe(429);
    expect((await call('/session/logout', { schemaVersion: 1 })).status).toBe(200);
    for (const reader of readers)
      await new Promise<void>((resolve) => {
        reader.once('end', resolve);
        reader.resume();
      });
    expect(api.streamCount).toBe(0);
  } finally {
    for (const reader of readers) reader.destroy();
    await api.close();
  }
}, 15000);
it('G11 HTTP rejects unknown, cross-profile and idempotency/body authority inputs, then rate limits writes', async () => {
  const { runtime, api, call } = await open();
  try {
    const plan = (await (
      await call('/plans', { schemaVersion: 1, scenario: 'success' })
    ).json()) as { id: string; digest: string };
    expect(
      (
        await call('/approvals', {
          schemaVersion: 1,
          planId: plan.id,
          planDigest: plan.digest,
          principalId: 'agent',
        })
      ).status,
    ).toBe(400);
    expect(
      (await call('/approvals', { schemaVersion: 1, planId: plan.id, planDigest: 'a'.repeat(64) }))
        .status,
    ).toBe(409);
    expect((await call('/runs/not-owned')).status).toBe(404);
    for (let index = 0; index < 7; index++)
      await call('/plans', { schemaVersion: 1, scenario: 'success' });
    expect((await call('/plans', { schemaVersion: 1, scenario: 'success' })).status).toBe(429);
    expect(runtime.store.db.prepare('SELECT * FROM attempts').all()).toHaveLength(0);
  } finally {
    await api.close();
  }
}, 15000);
