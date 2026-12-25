import Fastify from 'fastify';
import { FixtureRuntime } from '@studio/platform-node';
import { LocalSession } from '../local-session.js';
import type { HumanSession } from '../local-session.js';
import { registerAssetRoutes, buildUiAssetMap } from './assets.js';
import { registerRunRoutes } from './routes-runs.js';
import { registerSessionRoutes } from './routes-session.js';
import { registerErrorHandler, registerSecurityHook, sessionFrom } from './security.js';
import { registerSseRoute } from './sse.js';

/** Closed local validation API. All dependencies and paths originate in trusted local composition. */
export async function startLocalApi(
  runtime: FixtureRuntime,
  options: { uiDirectory?: string; now?: () => number } = {},
) {
  const app = Fastify({
    logger: false,
    trustProxy: false,
    bodyLimit: 65536,
    requestTimeout: 10000,
    connectionTimeout: 15000,
    keepAliveTimeout: 5000,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false, useDefaults: false } },
  });
  let origin = '';
  let auth!: LocalSession;
  const sessions = new WeakMap<object, HumanSession>();
  const planOwners = new Map<string, { principal: string; expiresAt: string }>();
  const streams = new Map<string, Set<() => void>>();
  const tasks = new Map<string, Promise<void>>();
  const errors = new Map<string, string>();
  const retire = (id: string) => {
    for (const close of streams.get(id) ?? []) close();
    streams.delete(id);
  };

  registerErrorHandler(app);
  registerSecurityHook(app, {
    getOrigin: () => origin,
    getAuth: () => auth,
    sessions,
  });

  const assertRunOwner = (request: object, runId: string): HumanSession => {
    const actor = sessionFrom(sessions, request);
    if (runtime.store.runInitiator(runId) !== actor.principalId) throw Error('FORBIDDEN');
    return actor;
  };

  registerSessionRoutes(app, { runtime, sessions, getAuth: () => auth });
  registerRunRoutes(app, {
    runtime,
    sessions,
    planOwners,
    tasks,
    errors,
    assertRunOwner,
  });
  registerSseRoute(app, { runtime, getAuth: () => auth, streams, assertRunOwner });

  const assets = options.uiDirectory ? buildUiAssetMap(options.uiDirectory) : new Map();
  registerAssetRoutes(app, assets);

  app.addHook('onClose', async () => {
    auth.close();
    await Promise.allSettled([...tasks.values()]);
  });

  await app.listen({ host: '127.0.0.1', port: 0 });
  origin = app.listeningOrigin;
  auth = new LocalSession(origin, options.now, retire);
  const bootstrapToken = auth.bootstrap();
  return {
    app,
    origin,
    bootstrapToken,
    get streamCount() {
      return runtime.events.count;
    },
    async close() {
      auth.close();
      await runtime.close();
      await app.close();
    },
  };
}
