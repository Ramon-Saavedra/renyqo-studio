import { parse, StudioError } from '@studio/contracts';
import type { FastifyInstance } from 'fastify';
import type { HumanSession } from '../local-session.js';
import type { LocalSession } from '../local-session.js';

export const securityHeaders = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

const errorStatuses = new Map<string, number>([
  ['INVALID_INPUT', 400],
  ['AUTH_REQUIRED', 401],
  ['CSRF_REQUIRED', 403],
  ['FORBIDDEN', 403],
  ['ORIGIN_REJECTED', 403],
  ['NOT_FOUND', 404],
  ['PLAN_STALE', 409],
  ['CONFLICT', 409],
  ['IDEMPOTENCY_CONFLICT', 409],
  ['SNAPSHOT_REQUIRED', 409],
  ['LIMIT_EXCEEDED', 413],
  ['QUEUE_FULL', 429],
  ['RATE_LIMITED', 429],
  ['SSE_LIMIT', 429],
  ['RESOURCE_UNAVAILABLE', 503],
  ['INTERNAL_ERROR', 500],
]);

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((caught, request, reply) => {
    const error = caught instanceof Error ? caught : new Error('INTERNAL_ERROR');
    const statusCode =
      'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : undefined;
    const validation = 'validation' in error && Boolean(error.validation);
    const code = validation
      ? 'INVALID_INPUT'
      : errorStatuses.has(error.message)
        ? error.message
        : statusCode === 413
          ? 'LIMIT_EXCEEDED'
          : statusCode === 400 || statusCode === 415
            ? 'INVALID_INPUT'
            : 'INTERNAL_ERROR';
    const body = parse(StudioError, {
      schemaVersion: 1,
      error: { code, message: code, requestId: request.id },
    });
    reply.code(errorStatuses.get(code)!).send(body);
  });
}

export function registerSecurityHook(
  app: FastifyInstance,
  deps: {
    getOrigin: () => string;
    getAuth: () => LocalSession;
    sessions: WeakMap<object, HumanSession>;
  },
): void {
  app.addHook('onRequest', async (request, reply) => {
    for (const [name, value] of Object.entries(securityHeaders)) reply.header(name, value);
    const raw = request.raw.url ?? '';
    if (raw.includes('?') && !/^\/api\/v1\/runs\/[^/?]+\/events\?/.test(raw))
      throw Error('INVALID_INPUT');
    if (raw.length > 2048 || /%2f|%5c|\\|\.\./i.test(raw)) throw Error('INVALID_INPUT');
    const header = (name: string) => {
      const value = request.headers[name];
      if (Array.isArray(value)) throw Error('INVALID_INPUT');
      return value;
    };
    if (
      request.headers['x-forwarded-host'] !== undefined ||
      request.headers['forwarded'] !== undefined ||
      request.headers['x-forwarded-for'] !== undefined
    )
      throw Error('ORIGIN_REJECTED');
    if (!raw.startsWith('/api/')) {
      if (
        request.headers.host !== new URL(deps.getOrigin()).host ||
        (request.headers.origin && request.headers.origin !== deps.getOrigin()) ||
        (request.headers['sec-fetch-site'] &&
          !['same-origin', 'none'].includes(String(request.headers['sec-fetch-site'])))
      )
        throw Error('ORIGIN_REJECTED');
      return;
    }
    const auth = deps.getAuth();
    auth.checkBrowser(
      {
        ...(header('host') ? { host: header('host')! } : {}),
        ...(header('origin') !== undefined ? { origin: header('origin')! } : {}),
        ...(header('sec-fetch-site') ? { fetchSite: header('sec-fetch-site')! } : {}),
      },
      request.method !== 'GET',
    );
    if (
      request.method !== 'GET' &&
      header('content-type')?.split(';')[0]?.trim() !== 'application/json'
    )
      throw Error('INVALID_INPUT');
    if (raw === '/api/v1/session/bootstrap' && request.method === 'POST') return;
    if (header('authorization') !== undefined) throw Error('FORBIDDEN');
    const session = auth.authenticate(
      header('cookie'),
      header('x-studio-csrf'),
      request.method !== 'GET',
    );
    deps.sessions.set(request, session);
  });
}

export function sessionFrom(
  sessions: WeakMap<object, HumanSession>,
  request: object,
): HumanSession {
  const value = sessions.get(request);
  if (!value) throw Error('AUTH_REQUIRED');
  return value;
}
