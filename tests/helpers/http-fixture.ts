import { expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { FixtureRuntime } from '../../packages/platform-node/src/fixture-runtime.js';
import { startLocalApi } from '../../apps/runner/src/api/start-local-api.js';

export type LocalApi = Awaited<ReturnType<typeof startLocalApi>>;
export type HumanCredentials = { cookie: string; csrf: string };

/** Each call owns a fresh database, runtime lease and ephemeral loopback listener. */
export async function openLocalApiFixture(options: {
  prefix: string;
  installationId: string;
  memoryGiB: number;
}) {
  const temporary = process.env.STUDIO_TEST_TMP;
  const helperManifest = process.env.STUDIO_JOB_MANIFEST;
  if (!temporary || !helperManifest) throw Error('Private fixture configuration required');
  const runtime = await FixtureRuntime.open({
    directory: fs.mkdtempSync(path.join(temporary, options.prefix)),
    node: process.execPath,
    helperManifest,
    fixture: path.resolve('packages/platform-node/src/execution-fixture.cjs'),
    installationId: options.installationId,
    migrations: path.resolve('migrations'),
    metrics: () => ({
      availableMemory: options.memoryGiB * 1024 ** 3,
      freeDisk: 200 * 1024 ** 3,
      diskCapacity: 1000 * 1024 ** 3,
      cpuBusy: 0.1,
    }),
  });
  try {
    return { runtime, api: await startLocalApi(runtime) };
  } catch (error) {
    await runtime.close();
    throw error;
  }
}

export async function authenticateHuman(api: LocalApi): Promise<HumanCredentials> {
  const response = await fetch(api.origin + '/api/v1/session/bootstrap', {
    method: 'POST',
    headers: {
      Origin: api.origin,
      'Content-Type': 'application/json',
      'Sec-Fetch-Site': 'same-origin',
    },
    body: JSON.stringify({ schemaVersion: 1, bootstrapToken: api.bootstrapToken }),
  });
  expect(response.status).toBe(200);
  const setCookie = response.headers.get('set-cookie');
  expect(setCookie).not.toBeNull();
  const body = (await response.json()) as { csrf: string };
  return { cookie: setCookie!.split(';')[0]!, csrf: body.csrf };
}

export function apiClient(api: LocalApi, auth: HumanCredentials, jsonOnRead = false) {
  return (route: string, body?: unknown, overrides: Record<string, string> = {}) =>
    fetch(api.origin + '/api/v1' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Origin: api.origin,
        'Sec-Fetch-Site': 'same-origin',
        Cookie: auth.cookie,
        'X-Studio-CSRF': auth.csrf,
        ...(body !== undefined || jsonOnRead ? { 'Content-Type': 'application/json' } : {}),
        ...overrides,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}
