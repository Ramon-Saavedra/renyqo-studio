import { it, expect } from 'vitest';
import Fastify from '../../apps/runner/node_modules/fastify/fastify.js';
import { parse, StudioError } from '../../packages/contracts/src/index.js';
import { registerErrorHandler } from '../../apps/runner/src/api/security.js';
import { openLocalApiFixture, authenticateHuman, apiClient } from '../helpers/http-fixture.js';

it('M03 actual HTTP error mapper emits only approved envelopes and status codes, including prototype-like messages', async () => {
  const app = Fastify({ logger: false });
  registerErrorHandler(app);
  app.get<{ Params: { code: string } }>('/errors/:code', async (request) => {
    throw Error(request.params.code);
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  try {
    const statuses: Record<string, number> = {
      INVALID_INPUT: 400,
      AUTH_REQUIRED: 401,
      CSRF_REQUIRED: 403,
      FORBIDDEN: 403,
      ORIGIN_REJECTED: 403,
      NOT_FOUND: 404,
      PLAN_STALE: 409,
      CONFLICT: 409,
      IDEMPOTENCY_CONFLICT: 409,
      SNAPSHOT_REQUIRED: 409,
      LIMIT_EXCEEDED: 413,
      QUEUE_FULL: 429,
      RATE_LIMITED: 429,
      SSE_LIMIT: 429,
      RESOURCE_UNAVAILABLE: 503,
      INTERNAL_ERROR: 500,
    };
    for (const [code, status] of Object.entries(statuses)) {
      const response = await fetch(app.listeningOrigin + '/errors/' + code);
      expect(response.status).toBe(status);
      expect(parse(StudioError, await response.json()).error).toMatchObject({
        code,
        message: code,
      });
    }
    for (const message of ['toString', 'constructor', '__proto__', 'private-secret-canary']) {
      const response = await fetch(app.listeningOrigin + '/errors/' + message);
      expect(response.status).toBe(500);
      const body = parse(StudioError, await response.json());
      expect(body.error.code).toBe('INTERNAL_ERROR');
      expect(JSON.stringify(body)).not.toContain(message);
    }
  } finally {
    await app.close();
  }
});

it('M02/M03 actual authenticated HTTP preserves admission, idempotency and terminal cleanup contracts', async () => {
  const { runtime, api } = await openLocalApiFixture({
    prefix: 'http-contract-',
    installationId: 'contract-test',
    memoryGiB: 2,
  });
  try {
    const credentials = await authenticateHuman(api),
      call = apiClient(api, credentials);
    const invalid = await call('/plans', {
      schemaVersion: 1,
      scenario: 'success',
      shell: 'forbidden',
    });
    expect(invalid.status).toBe(400);
    expect(parse(StudioError, await invalid.json()).error.code).toBe('INVALID_INPUT');
    const csrf = await call(
      '/plans',
      { schemaVersion: 1, scenario: 'success' },
      { 'X-Studio-CSRF': '' },
    );
    expect(csrf.status).toBe(403);
    expect(parse(StudioError, await csrf.json()).error.code).toBe('CSRF_REQUIRED');
    const plan = (await (
      await call('/plans', { schemaVersion: 1, scenario: 'success' })
    ).json()) as { id: string; digest: string };
    const approval = (await (
      await call('/approvals', { schemaVersion: 1, planId: plan.id, planDigest: plan.digest })
    ).json()) as { approvalId: string };
    const body = {
      schemaVersion: 1,
      planId: plan.id,
      planDigest: plan.digest,
      approvalId: approval.approvalId,
    };
    const denied = await call('/runs', body, { 'Idempotency-Key': 'contract' });
    expect(denied.status).toBe(503);
    const queued = (await denied.json()) as {
      run: { id: string; status: string; cleanupStatus: string };
    };
    expect(queued.run).toMatchObject({ status: 'queued', cleanupStatus: 'pending' });
    const conflict = await call(
      '/runs',
      { ...body, approvalId: 'different-approval' },
      { 'Idempotency-Key': 'contract' },
    );
    expect(conflict.status).toBe(409);
    expect(parse(StudioError, await conflict.json()).error.code).toBe('IDEMPOTENCY_CONFLICT');
    const canceled = await call('/runs/' + queued.run.id + '/cancel', {
      schemaVersion: 1,
      reason: 'human cancellation',
    });
    expect(canceled.status).toBe(202);
    const snapshot = await canceled.json();
    expect(snapshot).toMatchObject({
      status: 'canceled',
      cleanupStatus: 'complete',
      result: { accepted: false },
    });
    expect(runtime.store.db.prepare('SELECT * FROM attempts').all()).toHaveLength(0);
    expect(runtime.store.events(queued.run.id, 0).at(-1)).toMatchObject({
      type: 'run.finished',
      payload: { cleanupStatus: 'complete', acceptance: false },
    });
  } finally {
    await api.close();
  }
});

it('M03 revocation during final preflight remains FORBIDDEN instead of being mislabeled as resource pressure', async () => {
  const { runtime, api } = await openLocalApiFixture({
    prefix: 'http-revoked-',
    installationId: 'revoked-contract',
    memoryGiB: 10,
  });
  try {
    const credentials = await authenticateHuman(api),
      call = apiClient(api, credentials);
    const plan = (await (
      await call('/plans', { schemaVersion: 1, scenario: 'success' })
    ).json()) as { id: string; digest: string };
    const approval = (await (
      await call('/approvals', { schemaVersion: 1, planId: plan.id, planDigest: plan.digest })
    ).json()) as { approvalId: string };
    const original = runtime.store.enqueue.bind(runtime.store);
    // Controlled boundary fault: enqueue commits, then the principal is revoked before launch.
    runtime.store.enqueue = (...args: Parameters<typeof original>) => {
      const run = original(...args);
      runtime.store.db
        .prepare('UPDATE principals SET revoked_at=? WHERE id=?')
        .run(new Date().toISOString(), args[0]);
      return run;
    };
    const response = await call(
      '/runs',
      {
        schemaVersion: 1,
        planId: plan.id,
        planDigest: plan.digest,
        approvalId: approval.approvalId,
      },
      { 'Idempotency-Key': 'revoked' },
    );
    expect(response.status).toBe(403);
    expect(parse(StudioError, await response.json()).error.code).toBe('FORBIDDEN');
    expect(runtime.store.db.prepare('SELECT * FROM attempts').all()).toHaveLength(0);
    expect(runtime.store.db.prepare('SELECT * FROM resource_intents').all()).toHaveLength(0);
    runtime.store.enqueue = original;
  } finally {
    await api.close();
  }
});
