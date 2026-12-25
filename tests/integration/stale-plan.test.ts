import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { FixtureRuntime } from '../../packages/platform-node/src/fixture-runtime.js';
import { startLocalApi } from '../../apps/runner/src/api/start-local-api.js';
it('G11 HTTP context drift blocks the queued run with 409 and no execution intents or silent rerun', async () => {
  const directory = fs.mkdtempSync(path.join(process.env.STUDIO_TEST_TMP!, 'api-stale-')),
    fixture = path.join(directory, 'source.cjs');
  fs.copyFileSync('packages/platform-node/src/execution-fixture.cjs', fixture);
  const runtime = await FixtureRuntime.open({
      directory,
      node: process.execPath,
      helperManifest: process.env.STUDIO_JOB_MANIFEST!,
      fixture,
      installationId: 'stale-test',
      migrations: path.resolve('migrations'),
      metrics: () => ({
        availableMemory: 10 * 1024 ** 3,
        freeDisk: 200 * 1024 ** 3,
        diskCapacity: 1000 * 1024 ** 3,
        cpuBusy: 0.1,
      }),
    }),
    api = await startLocalApi(runtime);
  try {
    const bootstrap = await fetch(api.origin + '/api/v1/session/bootstrap', {
      method: 'POST',
      headers: { Origin: api.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 1, bootstrapToken: api.bootstrapToken }),
    });
    expect(bootstrap.status).toBe(200);
    const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0]!,
      csrf = ((await bootstrap.json()) as { csrf: string }).csrf;
    const call = (route: string, body: unknown) =>
      fetch(api.origin + '/api/v1' + route, {
        method: 'POST',
        headers: {
          Origin: api.origin,
          Cookie: cookie,
          'Content-Type': 'application/json',
          'X-Studio-CSRF': csrf,
          'Idempotency-Key': 'stale',
        },
        body: JSON.stringify(body),
      });
    const planResponse = await call('/plans', { schemaVersion: 1, scenario: 'success' });
    expect(planResponse.status).toBe(200);
    const plan = (await planResponse.json()) as { id: string; digest: string };
    const approvalResponse = await call('/approvals', {
      schemaVersion: 1,
      planId: plan.id,
      planDigest: plan.digest,
    });
    expect(approvalResponse.status).toBe(200);
    const approval = (await approvalResponse.json()) as { approvalId: string };
    fs.appendFileSync(fixture, '\n// controlled source drift\n');
    const body = {
      schemaVersion: 1,
      planId: plan.id,
      planDigest: plan.digest,
      approvalId: approval.approvalId,
    };
    const denied = await call('/runs', body);
    expect(denied.status).toBe(409);
    expect(await denied.json()).toMatchObject({ error: { code: 'PLAN_STALE' } });
    const row = runtime.store.db.prepare('SELECT id FROM runs').get() as { id: string };
    expect(runtime.store.snapshot(row.id)).toMatchObject({
      status: 'blocked',
      cleanupStatus: 'complete',
      result: { accepted: false, outcome: 'PLAN_STALE' },
    });
    expect(runtime.store.db.prepare('SELECT * FROM attempts').all()).toHaveLength(0);
    expect(runtime.store.db.prepare('SELECT * FROM resource_intents').all()).toHaveLength(0);
    const retry = await call('/runs', body);
    expect(retry.status).toBe(202);
    expect(runtime.store.db.prepare('SELECT * FROM runs').all()).toHaveLength(1);
    expect(runtime.store.snapshot(row.id).lastSequence).toBe(2);
  } finally {
    await api.close();
  }
}, 15000);
