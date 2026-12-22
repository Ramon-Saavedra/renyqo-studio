import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { EventQuery, RunParams } from '@studio/contracts';
import type { FixtureRuntime } from '@studio/platform-node';
import type { HumanSession } from '../local-session.js';
import type { LocalSession } from '../local-session.js';
import { securityHeaders } from './security.js';

export function registerSseRoute(
  app: FastifyInstance,
  deps: {
    runtime: FixtureRuntime;
    getAuth: () => LocalSession;
    streams: Map<string, Set<() => void>>;
    assertRunOwner: (request: object, runId: string) => HumanSession;
  },
): void {
  const sessionKey = (id: string) => createHash('sha256').update(id).digest('hex');

  app.get<{ Params: { id: string }; Querystring: { after?: string } }>(
    '/api/v1/runs/:id/events',
    { schema: { params: RunParams, querystring: EventQuery } },
    async (request, reply) => {
      const actor = deps.assertRunOwner(request, request.params.id);
      const cursor = request.headers['last-event-id'] ?? request.query.after ?? '0';
      if (typeof cursor !== 'string' || !/^\d{1,16}$/.test(cursor))
        throw Error('SNAPSHOT_REQUIRED');
      const stream = deps.runtime.events.subscribe(request.params.id, Number(cursor));
      reply.hijack();
      const socket = reply.raw;
      socket.writeHead(200, {
        ...securityHeaders,
        'Content-Type': 'text/event-stream; charset=utf-8',
        Connection: 'keep-alive',
      });
      socket.flushHeaders();
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval>;
      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        stream.close();
        deps.streams.get(sessionKey(actor.id))?.delete(close);
        if (deps.streams.get(sessionKey(actor.id))?.size === 0)
          deps.streams.delete(sessionKey(actor.id));
        if (socket.writableNeedDrain || socket.writableLength > 0) socket.destroy();
        else socket.end();
      };
      let owned = deps.streams.get(sessionKey(actor.id));
      if (!owned) {
        owned = new Set();
        deps.streams.set(sessionKey(actor.id), owned);
      }
      owned.add(close);
      socket.once('close', close);
      const write = async (text: string) => {
        if (closed) return false;
        if (!socket.write(text)) {
          await new Promise<void>((resolve, reject) => {
            const done = () => {
              clearTimeout(timer);
              socket.off('drain', done);
              socket.off('close', done);
              resolve();
            };
            const timer = setTimeout(() => {
              socket.off('drain', done);
              socket.off('close', done);
              reject(Error('SLOW_CLIENT'));
            }, 5000);
            socket.once('drain', done);
            socket.once('close', done);
          });
        }
        return !closed;
      };
      const auth = deps.getAuth();
      heartbeat = setInterval(() => {
        try {
          auth.authenticate('studio_session=' + actor.id, undefined, false, false);
          if (socket.writableLength > 1024 * 1024) throw Error('SLOW_CLIENT');
          if (!socket.writableNeedDrain) socket.write(': heartbeat\n\n');
        } catch {
          close();
        }
      }, 30000);
      void (async () => {
        try {
          for await (const event of stream.events) {
            auth.authenticate('studio_session=' + actor.id, undefined, false, false);
            if (
              !(await write(
                'id: ' +
                  event.sequence +
                  '\nevent: transition\ndata: ' +
                  JSON.stringify(event) +
                  '\n\n',
              ))
            )
              break;
          }
        } catch {
          if (!closed) socket.end('event: snapshot-required\ndata: {}\n\n');
        } finally {
          close();
        }
      })();
    },
  );
}
