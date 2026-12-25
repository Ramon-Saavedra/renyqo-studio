import { it, expect } from 'vitest';
import { startLocalApi } from '../../apps/runner/src/api/start-local-api.js';
import { backendFixture } from '../helpers/backend-fixture.mjs';
import { authenticateHuman, apiClient } from '../helpers/http-fixture.js';

it('G12 concurrent identical requests produce one execution without a false admission failure', async () => {
  const fixture = await backendFixture();
  const runtime = await fixture.open();
  const api = await startLocalApi(runtime);
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prepare = runtime.prepare.bind(runtime);
  let arrivals = 0;
  runtime.prepare = async (id: string) => {
    await prepare(id);
    if (++arrivals === 2) release();
    await barrier;
  };
  const execute = runtime.run.bind(runtime);
  let completion: ReturnType<typeof runtime.run> | undefined;
  runtime.run = (id: string) => {
    completion = execute(id);
    return completion;
  };
  try {
    const client = apiClient(api, await authenticateHuman(api));
    const planResponse = await client('/plans', { schemaVersion: 1, checkId: 'be.format.file' });
    expect(planResponse.status).toBe(200);
    const plan = await planResponse.json();
    const approvalResponse = await client('/approvals', {
      schemaVersion: 1,
      planId: plan.id,
      planDigest: plan.digest,
    });
    expect(approvalResponse.status).toBe(200);
    const approval = await approvalResponse.json();
    const body = {
      schemaVersion: 1,
      planId: plan.id,
      planDigest: plan.digest,
      approvalId: approval.approvalId,
    };
    const responses = await Promise.all([
      client('/runs', body, { 'Idempotency-Key': 'same-operation' }),
      client('/runs', body, { 'Idempotency-Key': 'same-operation' }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([202, 202]);
    const values = await Promise.all(responses.map((response) => response.json()));
    expect(values[0].run.id).toBe(values[1].run.id);
    expect(completion).toBeDefined();
    expect((await completion!).status).toBe('passed');
    expect(runtime.store.db.prepare('SELECT count(*) n FROM runs').get()).toMatchObject({ n: 1 });
    expect(runtime.store.db.prepare('SELECT count(*) n FROM attempts').get()).toMatchObject({
      n: 1,
    });
    const snapshot = await (await client('/runs/' + values[0].run.id)).json();
    expect(snapshot.blocked).toBeNull();
  } finally {
    release();
    await api.close();
  }
}, 30000);
