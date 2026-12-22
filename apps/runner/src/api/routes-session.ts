import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { BootstrapRequest, EmptyRequest, parse } from '@studio/contracts';
import type { FixtureRuntime } from '@studio/platform-node';
import type { HumanSession } from '../local-session.js';
import type { LocalSession } from '../local-session.js';
import { sessionFrom } from './security.js';

export function registerSessionRoutes(
  app: FastifyInstance,
  deps: {
    runtime: FixtureRuntime;
    sessions: WeakMap<object, HumanSession>;
    getAuth: () => LocalSession;
  },
): void {
  app.post(
    '/api/v1/session/bootstrap',
    { schema: { body: BootstrapRequest } },
    async (request, reply) => {
      const value = parse(BootstrapRequest, request.body);
      const auth = deps.getAuth();
      const actor = auth.exchange(value.bootstrapToken, randomUUID());
      deps.runtime.registerHuman(actor.principalId);
      reply.header('Set-Cookie', auth.cookie(actor));
      return {
        schemaVersion: 1,
        principalId: actor.principalId,
        kind: 'human',
        csrf: actor.csrf,
        epoch: deps.runtime.store.epoch,
      };
    },
  );
  app.get('/api/v1/session', async (request) => {
    const actor = sessionFrom(deps.sessions, request);
    return {
      schemaVersion: 1,
      principalId: actor.principalId,
      kind: 'human',
      csrf: actor.csrf,
      epoch: deps.runtime.store.epoch,
    };
  });
  app.post('/api/v1/session/logout', { schema: { body: EmptyRequest } }, async (request, reply) => {
    deps.getAuth().logout(sessionFrom(deps.sessions, request).id);
    reply.header(
      'Set-Cookie',
      'studio_session=; Path=/api/v1; HttpOnly; SameSite=Strict; Max-Age=0',
    );
    return { schemaVersion: 1, revoked: true };
  });
  app.get('/api/v1/context', async () => ({
    schemaVersion: 1,
    profile: 'private-controlled-fixture',
    checkId: 'studio.fixture',
  }));
}
