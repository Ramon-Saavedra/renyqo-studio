import { it, expect } from 'vitest';
import http from 'node:http';
import {
  openLocalApiFixture,
  authenticateHuman as authenticated,
  apiClient as client,
} from '../helpers/http-fixture.js';
const open = () =>
  openLocalApiFixture({ prefix: 'api-', installationId: 'api-fixture', memoryGiB: 10 });
it('G11 SEC01-04 real loopback socket rejects rebinding, CSRF, bearer elevation, malformed requests and bootstrap replay before effects', async () => {
  const { runtime, api } = await open();
  try {
    const auth = await authenticated(api),
      call = client(api, auth);
    expect((await call('/session')).status).toBe(200);
    const hostStatus = await new Promise<number>((resolve, reject) => {
      const request = http.get(
        api.origin + '/api/v1/session',
        {
          headers: {
            Host: 'evil.example',
            Origin: api.origin,
            Cookie: auth.cookie,
            'Sec-Fetch-Site': 'same-origin',
          },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode!);
        },
      );
      request.on('error', reject);
    });
    expect(hostStatus).toBe(403);
    for (const override of [
      { Origin: 'null' },
      { Origin: 'https://evil.example' },
      { 'X-Forwarded-Host': 'evil.example' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { Authorization: 'Bearer arbitrary-agent' },
    ])
      expect((await call('/session', undefined, override)).status, JSON.stringify(override)).toBe(
        403,
      );
    expect(
      (await call('/plans', { schemaVersion: 1, scenario: 'success' }, { 'X-Studio-CSRF': '' }))
        .status,
    ).toBe(403);
    expect(
      (await call('/plans', { schemaVersion: 1, scenario: 'success', executable: 'cmd.exe' }))
        .status,
    ).toBe(400);
    expect(
      (await call('/plans', { schemaVersion: 1, scenario: 'success' }, { Origin: '' })).status,
    ).toBe(403);
    expect((await call('/plans', { schemaVersion: 1, scenario: 123 })).status).toBe(400);
    expect(
      (await call('/session/bootstrap', { schemaVersion: 1, bootstrapToken: api.bootstrapToken }))
        .status,
    ).toBe(401);
    expect(runtime.store.db.prepare('SELECT * FROM runs').all()).toHaveLength(0);
    const oversized = await fetch(api.origin + '/api/v1/plans', {
      method: 'POST',
      headers: {
        Origin: api.origin,
        'Content-Type': 'application/json',
        Cookie: auth.cookie,
        'X-Studio-CSRF': auth.csrf,
      },
      body: JSON.stringify({ payload: 'x'.repeat(70000) }),
    });
    expect(oversized.status).toBe(413);
    expect(api.app.server.address()).toMatchObject({ address: '127.0.0.1' });
  } finally {
    await api.close();
  }
}, 15000);
it('G11 D/E real HTTP human approval -> Job -> durable SSE/output -> terminal evidence and idempotent retry', async () => {
  const { runtime, api } = await open();
  try {
    const auth = await authenticated(api),
      call = client(api, auth);
    const plan = (await (
      await call('/plans', { schemaVersion: 1, scenario: 'secret' })
    ).json()) as { id: string; digest: string };
    const approval = (await (
      await call('/approvals', { schemaVersion: 1, planId: plan.id, planDigest: plan.digest })
    ).json()) as { approvalId: string };
    const body = {
        schemaVersion: 1,
        planId: plan.id,
        planDigest: plan.digest,
        approvalId: approval.approvalId,
      },
      key = crypto.randomUUID();
    const response = await call('/runs', body, { 'Idempotency-Key': key });
    expect(response.status).toBe(202);
    const created = (await response.json()) as { run: { id: string } };
    const id = created.run.id;
    const controller = new AbortController();
    const stream = await fetch(api.origin + '/api/v1/runs/' + id + '/events?after=0', {
      headers: { Origin: api.origin, Cookie: auth.cookie },
      signal: controller.signal,
    });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader(),
      decoder = new TextDecoder();
    let text = '';
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      while (!text.includes('run.finished')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
      }
    } finally {
      clearTimeout(timer);
      controller.abort();
      await reader.cancel().catch(() => undefined);
    }
    expect(text).toContain('run.finished');
    expect(text).toContain('attempt.output');
    expect(text).not.toContain('fixture-secret-123456789');
    expect(text).toContain('[REDACTED]');
    const ids = [...text.matchAll(/^id: (\d+)$/gm)].map((value) => Number(value[1]));
    expect(ids).toEqual(Array.from({ length: ids.length }, (_, i) => i + 1));
    const detail = (await (await call('/runs/' + id)).json()) as {
      status: string;
      lastSequence: number;
    };
    expect(detail.status).toBe('passed');
    const duplicate = (await (await call('/runs', body, { 'Idempotency-Key': key })).json()) as {
      run: { id: string };
    };
    expect(duplicate.run.id).toBe(id);
    expect(runtime.store.db.prepare('SELECT * FROM attempts').all()).toHaveLength(1);
    expect((await call('/runs/' + id + '/events?after=999')).status).toBe(409);
    const output = await (await call('/runs/' + id + '/output')).text();
    expect(output).toContain('[REDACTED]');
    expect(output).not.toContain('fixture-secret-123456789');
    expect(runtime.store.db.prepare('PRAGMA integrity_check').get()).toEqual({
      integrity_check: 'ok',
    });
  } finally {
    await api.close();
  }
}, 20000);
it('G11 E real stream closes on logout and active cancellation persists a truthful result', async () => {
  const { runtime, api } = await open();
  try {
    const auth = await authenticated(api),
      call = client(api, auth),
      plan = (await (await call('/plans', { schemaVersion: 1, scenario: 'hold' })).json()) as {
        id: string;
        digest: string;
      };
    const approval = (await (
      await call('/approvals', { schemaVersion: 1, planId: plan.id, planDigest: plan.digest })
    ).json()) as { approvalId: string };
    const response = await call(
      '/runs',
      {
        schemaVersion: 1,
        planId: plan.id,
        planDigest: plan.digest,
        approvalId: approval.approvalId,
      },
      { 'Idempotency-Key': crypto.randomUUID() },
    );
    const { run } = (await response.json()) as { run: { id: string } };
    const stream = await call('/runs/' + run.id + '/events?after=0'),
      reader = stream.body!.getReader();
    await reader.read();
    expect(api.streamCount).toBe(1);
    expect(
      (
        await call('/runs/' + run.id + '/cancel', {
          schemaVersion: 1,
          reason: 'human cancellation',
        })
      ).status,
    ).toBe(202);
    expect((await call('/session/logout', { schemaVersion: 1 })).status).toBe(200);
    while (!(await reader.read()).done) {}
    expect(api.streamCount).toBe(0);
    expect((await call('/session')).status).toBe(401);
    await api.close();
    expect(runtime.events.count).toBe(0);
  } finally {
    await api.close();
  }
}, 15000);
