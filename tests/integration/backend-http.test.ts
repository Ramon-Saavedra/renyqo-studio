import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { startLocalApi } from '../../apps/runner/src/api/start-local-api.js';
import { backendFixture } from '../helpers/backend-fixture.mjs';
import { authenticateHuman, apiClient } from '../helpers/http-fixture.js';

it('G12 actual HTTP rejects unauthorized requests and arbitrary Backend parameters before effects', async () => {
  const fixture = await backendFixture();
  const runtime = await fixture.open();
  const api = await startLocalApi(runtime);
  try {
    const request = { schemaVersion: 1, checkId: 'be.format.file' };
    const unauthenticated = await fetch(api.origin + '/api/v1/plans', {
      method: 'POST',
      headers: {
        Origin: api.origin,
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin',
      },
      body: JSON.stringify(request),
    });
    expect(unauthenticated.status).toBe(401);
    const client = apiClient(api, await authenticateHuman(api));
    for (const override of [
      { target: '../other.ts' },
      { argv: ['--write'] },
      { env: { NODE_OPTIONS: 'unsafe' } },
      { cwd: 'C:/other' },
    ]) {
      const rejected = await client('/plans', { ...request, ...override });
      expect(rejected.status).toBe(400);
    }
    const response = await client('/plans', request);
    expect(response.status).toBe(200);
    const plan = await response.json();
    expect(plan).toMatchObject({
      checkId: 'be.format.file',
      risk: 'safe-local',
      context: { target: 'src/main.ts', formatterVersion: '3.10.3' },
    });
    const missingApproval = await client(
      '/runs',
      {
        schemaVersion: 1,
        planId: plan.id,
        planDigest: plan.digest,
        approvalId: 'missing-approval',
      },
      { 'Idempotency-Key': 'missing-approval' },
    );
    expect(missingApproval.status).not.toBe(202);
    expect(runtime.store.db.prepare('SELECT count(*) n FROM attempts').get()).toMatchObject({
      n: 0,
    });
  } finally {
    await api.close();
  }
}, 30000);

it('G12 actual HTTP marks an ignored target after approval stale without launching a process', async () => {
  const fixture = await backendFixture();
  const runtime = await fixture.open();
  const api = await startLocalApi(runtime);
  try {
    const client = apiClient(api, await authenticateHuman(api));
    const plan = await (
      await client('/plans', { schemaVersion: 1, checkId: 'be.format.file' })
    ).json();
    const approval = await (
      await client('/approvals', { schemaVersion: 1, planId: plan.id, planDigest: plan.digest })
    ).json();
    fs.writeFileSync(path.join(fixture.directory, '.prettierignore'), 'src/main.ts\n');
    const response = await client(
      '/runs',
      {
        schemaVersion: 1,
        planId: plan.id,
        planDigest: plan.digest,
        approvalId: approval.approvalId,
      },
      { 'Idempotency-Key': 'ignored-after-approval' },
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: 'PLAN_STALE' } });
    expect(runtime.store.db.prepare('SELECT status FROM runs').get()).toMatchObject({
      status: 'blocked',
    });
    expect(runtime.store.db.prepare('SELECT count(*) n FROM attempts').get()).toMatchObject({
      n: 0,
    });
  } finally {
    await api.close();
  }
}, 30000);
