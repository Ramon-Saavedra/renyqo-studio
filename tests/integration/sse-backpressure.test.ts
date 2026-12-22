import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { FixtureRuntime } from '../../packages/platform-node/src/fixture-runtime.js';
import { startLocalApi } from '../../apps/runner/src/api/start-local-api.js';
it('REL08 real paused HTTP consumer hits backpressure, disconnects within bounded buffers and releases its transport ownership', async () => {
  const runtime = await FixtureRuntime.open({
      directory: fs.mkdtempSync(path.join(process.env.STUDIO_TEST_TMP!, 'sse-pressure-')),
      node: process.execPath,
      helperManifest: process.env.STUDIO_JOB_MANIFEST!,
      fixture: path.resolve('packages/platform-node/src/execution-fixture.cjs'),
      installationId: 'sse-pressure-test',
      migrations: path.resolve('migrations'),
      metrics: () => ({
        availableMemory: 10 * 1024 ** 3,
        freeDisk: 200 * 1024 ** 3,
        diskCapacity: 1000 * 1024 ** 3,
        cpuBusy: 0.1,
      }),
    }),
    api = await startLocalApi(runtime);
  let incoming: http.IncomingMessage | undefined,
    completion: ReturnType<FixtureRuntime['run']> | undefined,
    runId: string | undefined;
  let response: http.ServerResponse | undefined;
  let maxBuffered = 0,
    sawBackpressure = false;
  const transportClosed = new Promise<void>((resolve) => {
    api.app.server.on('request', (request, outgoing) => {
      if (request.url?.endsWith('/events?after=0')) {
        response = outgoing;
        outgoing.once('close', resolve);
      }
    });
  });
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
      plan = runtime.seal(principal, 'hold'),
      approval = runtime.store.approve(principal, plan.id, plan.digest),
      run = runtime.store.enqueue(principal, plan.id, plan.digest, approval, crypto.randomUUID());
    runId = run.id;
    completion = runtime.run(run.id, 30000);
    incoming = await new Promise<http.IncomingMessage>((resolve, reject) => {
      http
        .get(
          api.origin + '/api/v1/runs/' + run.id + '/events?after=0',
          { agent: false, headers: { Origin: api.origin, Cookie: cookie } },
          resolve,
        )
        .on('error', reject);
    });
    incoming.pause();
    incoming.on('error', () => {});
    const attempt = (
        runtime.store.db.prepare('SELECT id FROM attempts WHERE run_id=?').get(run.id) as {
          id: string;
        }
      ).id,
      resources = runtime.store.db
        .prepare('SELECT id,kind FROM managed_resources WHERE run_id=?')
        .all(run.id) as { id: string; kind: string }[],
      intent = (
        runtime.store.db
          .prepare("SELECT id FROM resource_intents WHERE run_id=? AND operation='terminate'")
          .get(run.id) as { id: string }
      ).id;
    const active = {
      runId: run.id,
      attemptId: attempt,
      processResourceId: resources.find((row) => row.kind === 'process')!.id,
      scratchResourceId: resources.find((row) => row.kind === 'scratch')!.id,
      terminationIntentId: intent,
      scenario: 'hold' as const,
      context: plan.context,
    };
    for (let index = 0; index < 1500 && api.streamCount > 0; index++) {
      runtime.store.recordOutput(active, 'out', 'x'.repeat(8000) + '\n');
      await new Promise<void>((resolve) => setImmediate(resolve));
      maxBuffered = Math.max(maxBuffered, response?.writableLength ?? 0);
      sawBackpressure ||= response?.writableNeedDrain ?? false;
    }
    expect(sawBackpressure).toBe(true);
    expect(maxBuffered).toBeLessThanOrEqual(1024 ** 2);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        transportClosed,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('Slow transport remained open')), 7000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    expect(api.streamCount).toBe(0);
    runtime.cancel(run.id);
    const terminal = await completion;
    expect(terminal.cleanupStatus).toBe('complete');
  } finally {
    incoming?.destroy();
    if (runId)
      try {
        runtime.cancel(runId);
      } catch {}
    await completion?.catch(() => undefined);
    await api.close();
  }
}, 15000);
