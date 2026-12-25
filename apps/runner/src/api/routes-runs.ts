import type { FastifyInstance } from 'fastify';
import {
  CancelRequest,
  FixtureApprovalRequest,
  PlanRequest,
  FixtureRunRequest,
  RunParams,
  parse,
} from '@studio/contracts';
import type { FixtureRuntime } from '@studio/platform-node';
import type { HumanSession } from '../local-session.js';
import { sessionFrom } from './security.js';

export type PlanOwner = { principal: string; expiresAt: string };

export function registerRunRoutes(
  app: FastifyInstance,
  deps: {
    runtime: FixtureRuntime;
    sessions: WeakMap<object, HumanSession>;
    planOwners: Map<string, PlanOwner>;
    tasks: Map<string, Promise<void>>;
    errors: Map<string, string>;
    assertRunOwner: (request: object, runId: string) => HumanSession;
  },
): void {
  app.post('/api/v1/plans', { schema: { body: PlanRequest } }, async (request) => {
    for (const [id, owner] of deps.planOwners)
      if (owner.expiresAt <= new Date().toISOString()) deps.planOwners.delete(id);
    if (deps.planOwners.size >= 100) throw Error('QUEUE_FULL');
    const actor = sessionFrom(deps.sessions, request);
    const input = parse(PlanRequest, request.body);
    const plan =
      'checkId' in input
        ? await deps.runtime.sealBackend(actor.principalId)
        : deps.runtime.seal(actor.principalId, input.scenario);
    deps.planOwners.set(plan.id, { principal: actor.principalId, expiresAt: plan.expiresAt });
    return plan;
  });
  app.post('/api/v1/approvals', { schema: { body: FixtureApprovalRequest } }, async (request) => {
    const value = parse(FixtureApprovalRequest, request.body);
    const actor = sessionFrom(deps.sessions, request);
    if (deps.planOwners.get(value.planId)?.principal !== actor.principalId)
      throw Error('FORBIDDEN');
    return {
      schemaVersion: 1,
      approvalId: deps.runtime.store.approve(actor.principalId, value.planId, value.planDigest),
    };
  });
  app.post('/api/v1/runs', { schema: { body: FixtureRunRequest } }, async (request, reply) => {
    const value = parse(FixtureRunRequest, request.body);
    const actor = sessionFrom(deps.sessions, request);
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string') throw Error('INVALID_INPUT');
    const run = deps.runtime.store.enqueue(
      actor.principalId,
      value.planId,
      value.planDigest,
      value.approvalId,
      key,
    );
    if (run.status === 'queued' && !deps.tasks.has(run.id)) {
      let execution: ReturnType<FixtureRuntime['run']>;
      try {
        await deps.runtime.prepare(run.id);
        // A duplicate request may have started or completed this run while preflight awaited I/O.
        const current = deps.runtime.store.snapshot(run.id);
        if (current.status !== 'queued' || deps.tasks.has(run.id)) {
          deps.runtime.discardPrepared(run.id);
          reply.code(202);
          return { schemaVersion: 1, run: current };
        }
        execution = deps.runtime.run(run.id);
        deps.errors.delete(run.id);
      } catch (error) {
        if (error instanceof Error && error.message === 'PLAN_STALE') {
          if (deps.runtime.store.snapshot(run.id).status === 'queued')
            deps.runtime.store.blockStale(run.id);
          throw error;
        }
        if (!(error instanceof Error) || error.message !== 'RESOURCE_UNAVAILABLE') throw error;
        deps.errors.set(run.id, error.message);
        reply.code(503);
        return {
          schemaVersion: 1,
          run,
          blocked: 'RESOURCE_UNAVAILABLE',
          admission: deps.runtime.lastAdmission ?? null,
        };
      }
      const task = execution
        .then(
          () => undefined,
          () => {
            deps.errors.set(run.id, 'RECOVERY_REQUIRED');
          },
        )
        .finally(() => deps.tasks.delete(run.id));
      deps.tasks.set(run.id, task);
    }
    reply.code(202);
    return { schemaVersion: 1, run: deps.runtime.store.snapshot(run.id) };
  });
  app.get<{ Params: { id: string } }>(
    '/api/v1/runs/:id',
    { schema: { params: RunParams } },
    async (request) => {
      deps.assertRunOwner(request, request.params.id);
      return {
        schemaVersion: 1,
        ...deps.runtime.store.snapshot(request.params.id),
        blocked: deps.errors.get(request.params.id) ?? null,
      };
    },
  );
  app.post<{ Params: { id: string } }>(
    '/api/v1/runs/:id/cancel',
    { schema: { params: RunParams, body: CancelRequest } },
    async (request, reply) => {
      deps.assertRunOwner(request, request.params.id);
      reply.code(202);
      return { schemaVersion: 1, ...deps.runtime.cancel(request.params.id) };
    },
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/runs/:id/output',
    { schema: { params: RunParams } },
    async (request) => {
      deps.assertRunOwner(request, request.params.id);
      return {
        schemaVersion: 1,
        lines: deps.runtime.store.recentOutputLines(request.params.id),
        bounded: true,
      };
    },
  );
}
