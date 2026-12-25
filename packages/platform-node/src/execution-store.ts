import { ExecutionQueries } from './execution-queries.js';
import fs from 'node:fs';
import { assertPrivateDatabaseFile } from './database-path.js';
import { canonicalJson, fixturePlanSnapshot, backendPlanSnapshot } from '@studio/engine';
import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import {
  parse,
  FixtureMode,
  ExecutionContext as ExecutionContextSchema,
  RunEvent as RunEventSchema,
} from '@studio/contracts';
import type {
  FixtureContext,
  BackendContext,
  BackendFormatPlan,
  ExecutionContext,
  FixturePlan,
  RunEvent,
  RunState,
  RunSnapshot,
} from '@studio/contracts';
export type { RunSnapshot } from '@studio/contracts';
interface PlanRow {
  id: string;
  plan_digest: string;
  context_digest: string;
  scope_digest: string;
  risk: string;
  policy_version: number;
  check_id: string;
  check_version: number;
  parameters_digest: string;
  parameters_json: string;
  context_json: string;
  expires_at: string;
}
interface RunRow {
  id: string;
  plan_id: string;
  initiator_id: string;
  approval_id: string;
  status: RunState;
  last_sequence: number;
  cleanup_status: string;
  acceptance_json: string;
  request_digest: string;
}
export interface ActiveExecution {
  runId: string;
  attemptId: string;
  processResourceId: string;
  scratchResourceId: string;
  terminationIntentId: string;
  artifactResourceId?: string;
  checkId: string;
  scenario?: FixtureMode;
  context: ExecutionContext;
}
export interface Completion {
  status: 'passed' | 'failed' | 'canceled' | 'interrupted' | 'unknown';
  exitCode: number | null;
  outcome: string;
  treeEmpty: boolean;
  streamsClosed: boolean;
  evidenceComplete: boolean;
  result: unknown;
  endContext?: ExecutionContext | null;
  artifacts?: readonly {
    id: string;
    rootId: 'logs' | 'artifacts';
    relativePath: string;
    sha256: string;
    bytes: number;
    kind: 'log' | 'result';
  }[];
}
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
/** Only trusted local composition calls this writer. Browser requests never supply lifecycle results. */
export class ExecutionStore {
  readonly db: Database.Database;
  private readonly queries: ExecutionQueries;
  constructor(
    file: string,
    readonly installationId: string,
    readonly epoch: string,
    private readonly publish: (event: RunEvent) => void,
    private readonly beforeCommit?: () => void,
  ) {
    assertPrivateDatabaseFile(file);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
      throw Error('Invalid database identity');
    this.db = new Database(file);
    this.db.pragma('foreign_keys=ON');
    this.db.pragma('synchronous=FULL');
    this.db.pragma('busy_timeout=1000');
    if (this.db.pragma('user_version', { simple: true }) !== 2) {
      this.db.close();
      throw Error('M02 required');
    }
    this.queries = new ExecutionQueries(this.db);
  }
  close(): void {
    this.db.close();
  }
  private admissionStorage(): void {
    const file = this.db.name;
    const wal = file + '-wal';
    if (
      fs.statSync(file).size >= 512 * 1024 ** 2 ||
      (fs.existsSync(wal) && fs.statSync(wal).size >= 256 * 1024 ** 2)
    )
      throw Error('RESOURCE_UNAVAILABLE');
  }
  private row<T>(sql: string, ...parameters: (string | number)[]): T {
    const row = this.db.prepare(sql).get(...parameters) as T | undefined;
    if (!row) throw Error('NOT_FOUND');
    return row;
  }
  private insert(table: string, row: Record<string, unknown>): void {
    const keys = Object.keys(row);
    this.db
      .prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
      .run(...Object.values(row));
  }
  private transaction<T>(
    work: (
      emit: (run: string, type: RunEvent['type'], payload: unknown, attempt?: string) => void,
    ) => T,
  ): T {
    const events: RunEvent[] = [];
    const value = this.db
      .transaction(() => {
        const result = work((run, type, payload, attempt) => {
          const sequence =
            this.row<{ last_sequence: number }>('SELECT last_sequence FROM runs WHERE id=?', run)
              .last_sequence + 1;
          const at = new Date().toISOString();
          this.insert('run_events', {
            run_id: run,
            seq: sequence,
            schema_version: 1,
            attempt_id: attempt ?? null,
            type,
            at,
            payload_json: JSON.stringify(payload),
          });
          events.push(
            parse(RunEventSchema, {
              schemaVersion: 1,
              runId: run,
              sequence,
              at,
              type,
              ...(attempt ? { attemptId: attempt } : {}),
              payload,
            }),
          );
        });
        this.beforeCommit?.();
        return result;
      })
      .immediate();
    for (const event of events) this.publish(event);
    return value;
  }
  registerHuman(id: string): void {
    this.insert('principals', {
      id,
      kind: 'human',
      scopes_json: JSON.stringify([
        'fixture:approve',
        'fixture:execute',
        'backend:approve',
        'backend:execute',
      ]),
      revoked_at: null,
    });
  }
  private human(id: string, scope: string): void {
    const principal = this.row<{ kind: string; scopes_json: string; revoked_at: string | null }>(
      'SELECT * FROM principals WHERE id=?',
      id,
    );
    if (
      principal.kind !== 'human' ||
      principal.revoked_at ||
      !(JSON.parse(principal.scopes_json) as string[]).includes(scope)
    )
      throw Error('FORBIDDEN');
  }
  private plan(id: string, expectedDigest: string): PlanRow {
    const plan = this.row<PlanRow>('SELECT * FROM plans WHERE id=?', id);
    if (plan.plan_digest !== expectedDigest || plan.expires_at <= new Date().toISOString())
      throw Error('PLAN_STALE');
    return plan;
  }
  private sealSnapshot(
    snapshot: ReturnType<typeof fixturePlanSnapshot> | ReturnType<typeof backendPlanSnapshot>,
    risk: 'safe-local' | 'human-required',
  ) {
    this.admissionStorage();
    const id = randomUUID();
    const { definition, parameters, scope, context, createdAt, expiresAt } = snapshot;
    const contextDigest = digest(context),
      scopeDigest = digest(scope),
      parametersDigest = digest(parameters);
    const planDigest = digest(snapshot);
    const policyVersion = 'policyVersion' in definition ? definition.policyVersion : 1;
    this.insert('plans', {
      id,
      plan_digest: planDigest,
      context_digest: contextDigest,
      scope_digest: scopeDigest,
      policy_version: policyVersion,
      risk,
      check_id: definition.id,
      check_version: 1,
      parameters_digest: parametersDigest,
      definition_json: JSON.stringify(definition),
      context_json: JSON.stringify(context),
      parameters_json: JSON.stringify(parameters),
      scope_json: JSON.stringify(scope),
      created_at: createdAt,
      expires_at: expiresAt,
    });
    return { id, digest: planDigest, expiresAt };
  }
  seal(principal: string, scenario: FixtureMode, context: FixtureContext): FixturePlan {
    this.human(principal, 'fixture:execute');
    parse(FixtureMode, scenario);
    const now = Date.now(),
      createdAt = new Date(now).toISOString(),
      expiresAt = new Date(now + 120000).toISOString();
    const value = this.sealSnapshot(
      fixturePlanSnapshot(scenario, context, createdAt, expiresAt),
      'human-required',
    );
    return {
      schemaVersion: 1,
      checkId: 'studio.fixture',
      stepKey: 'only',
      risk: 'human-required',
      ...value,
      scenario,
      context,
    };
  }
  sealBackend(principal: string, context: BackendContext): BackendFormatPlan {
    this.human(principal, 'backend:execute');
    const now = Date.now(),
      createdAt = new Date(now).toISOString(),
      expiresAt = new Date(now + 120000).toISOString();
    const value = this.sealSnapshot(
      backendPlanSnapshot(context, createdAt, expiresAt),
      'safe-local',
    );
    return {
      schemaVersion: 1,
      checkId: 'be.format.file',
      stepKey: 'only',
      risk: 'safe-local',
      ...value,
      context,
    };
  }
  contextForRun(runId: string): ExecutionContext {
    const row = this.row<{ context_json: string }>(
      'SELECT p.context_json FROM plans p JOIN runs r ON r.plan_id=p.id WHERE r.id=?',
      runId,
    );
    return parse(ExecutionContextSchema, JSON.parse(row.context_json));
  }
  approve(principal: string, planId: string, planDigest: string): string {
    this.admissionStorage();
    const checkedPlan = this.plan(planId, planDigest);
    this.human(
      principal,
      checkedPlan.check_id === 'be.format.file' ? 'backend:approve' : 'fixture:approve',
    );
    const plan = checkedPlan,
      id = randomUUID();
    this.insert('approvals', {
      id,
      principal_id: principal,
      plan_id: planId,
      plan_digest: planDigest,
      context_digest: plan.context_digest,
      scope_digest: plan.scope_digest,
      action: 'execute',
      issued_at: new Date().toISOString(),
      expires_at: plan.expires_at,
    });
    return id;
  }
  enqueue(
    principal: string,
    planId: string,
    planDigest: string,
    approvalId: string,
    key: string,
  ): RunSnapshot {
    if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(key)) throw Error('INVALID_INPUT');
    const bodyDigest = digest({ planId, planDigest, approvalId });
    return this.transaction((emit) => {
      const requestedPlan = this.row<PlanRow>('SELECT * FROM plans WHERE id=?', planId);
      this.human(
        principal,
        requestedPlan.check_id === 'be.format.file' ? 'backend:execute' : 'fixture:execute',
      );
      const existing = this.db
        .prepare('SELECT * FROM runs WHERE initiator_id=? AND idempotency_key=?')
        .get(principal, key) as RunRow | undefined;
      if (existing) {
        if (existing.request_digest !== bodyDigest) throw Error('IDEMPOTENCY_CONFLICT');
        return this.snapshot(existing.id);
      }
      this.admissionStorage();
      if (
        (
          this.db.prepare("SELECT count(*) count FROM runs WHERE status='queued'").get() as {
            count: number;
          }
        ).count >= 100
      )
        throw Error('QUEUE_FULL');
      const plan = this.plan(planId, planDigest);
      this.authorization(principal, plan, approvalId);
      const id = randomUUID();
      this.insert('runs', {
        id,
        plan_id: planId,
        plan_digest: planDigest,
        context_digest: plan.context_digest,
        scope_digest: plan.scope_digest,
        risk: plan.risk,
        check_id: plan.check_id,
        check_version: plan.check_version,
        parameters_digest: plan.parameters_digest,
        initiator_id: principal,
        approval_id: approvalId,
        action: 'execute',
        idempotency_key: key,
        request_digest: bodyDigest,
        status: 'queued',
        cleanup_status: 'pending',
        created_at: new Date().toISOString(),
        acceptance_json: '{}',
      });
      emit(id, 'run.queued', { planId });
      return this.snapshot(id);
    });
  }
  private authorization(principal: string, plan: PlanRow, approvalId: string): void {
    this.human(
      principal,
      plan.check_id === 'be.format.file' ? 'backend:execute' : 'fixture:execute',
    );
    const approval = this.row<{
      principal_id: string;
      plan_id: string;
      plan_digest: string;
      expires_at: string;
    }>('SELECT * FROM approvals WHERE id=?', approvalId);
    if (
      approval.principal_id !== principal ||
      approval.plan_id !== plan.id ||
      approval.plan_digest !== plan.plan_digest ||
      approval.expires_at <= new Date().toISOString()
    )
      throw Error('FORBIDDEN');
  }
  activate(
    runId: string,
    expectedContext: ExecutionContext,
    directory: string,
    artifactDirectory?: string,
  ): ActiveExecution {
    return this.transaction((emit) => {
      const run = this.row<RunRow>('SELECT * FROM runs WHERE id=?', runId);
      if (run.status !== 'queued') throw Error('CONFLICT');
      const stored = this.row<PlanRow>('SELECT * FROM plans WHERE id=?', run.plan_id),
        plan = this.plan(stored.id, stored.plan_digest);
      this.authorization(run.initiator_id, plan, run.approval_id);
      if (plan.context_digest !== digest(expectedContext)) throw Error('PLAN_STALE');
      const at = new Date().toISOString(),
        attempt = randomUUID(),
        processResource = randomUUID(),
        scratchResource = randomUUID(),
        termination = randomUUID();
      this.db.prepare("UPDATE runs SET status='running',started_at=? WHERE id=?").run(at, runId);
      this.insert('attempts', {
        id: attempt,
        run_id: runId,
        plan_id: plan.id,
        step_key: 'only',
        check_id: plan.check_id,
        check_version: plan.check_version,
        parameters_digest: plan.parameters_digest,
        ordinal: 1,
        status: 'running',
        started_at: at,
        start_fingerprint: plan.context_digest,
      });
      for (const [id, kind, identity] of [
        [processResource, 'process', { epoch: this.epoch }],
        [scratchResource, 'scratch', { directory }],
      ] as const) {
        this.insert('managed_resources', {
          id,
          installation_id: this.installationId,
          run_id: runId,
          attempt_id: attempt,
          adapter_id: plan.check_id,
          adapter_version: 1,
          kind,
          creator: run.initiator_id,
          state: 'planned',
          disposable_class: kind === 'scratch' ? 'protected' : 'owned',
          ...(kind === 'scratch' ? { protection_reason: 'M02 fixture diagnostic retained' } : {}),
          created_at: at,
          identity_json: JSON.stringify(identity),
          policy_version: plan.policy_version,
        });
        this.insert('resource_intents', {
          id: randomUUID(),
          resource_id: id,
          installation_id: this.installationId,
          run_id: runId,
          attempt_id: attempt,
          operation: 'create',
          expected_json: JSON.stringify(identity),
          requested_at: at,
        });
      }
      let artifactResource: string | undefined;
      if (artifactDirectory) {
        artifactResource = randomUUID();
        const identity = {
          directory: artifactDirectory,
          entries: [
            'stdout.log',
            'stderr.log',
            'result.json',
            ...(plan.check_id === 'be.format.file' ? ['format-inputs.txt'] : []),
            ...Array.from({ length: 7 }, (_, i) => [
              'stdout-' + (i + 1) + '.log',
              'stderr-' + (i + 1) + '.log',
            ]).flat(),
          ],
        };
        this.insert('managed_resources', {
          id: artifactResource,
          installation_id: this.installationId,
          run_id: runId,
          attempt_id: attempt,
          adapter_id: plan.check_id,
          adapter_version: 1,
          kind: 'artifact',
          creator: run.initiator_id,
          state: 'planned',
          disposable_class: 'protected',
          protection_reason: 'M02 evidence retained',
          created_at: at,
          identity_json: JSON.stringify(identity),
          policy_version: plan.policy_version,
        });
        this.insert('resource_intents', {
          id: randomUUID(),
          resource_id: artifactResource,
          installation_id: this.installationId,
          run_id: runId,
          attempt_id: attempt,
          operation: 'create',
          expected_json: JSON.stringify(identity),
          requested_at: at,
        });
      }
      this.insert('resource_intents', {
        id: termination,
        resource_id: processResource,
        installation_id: this.installationId,
        run_id: runId,
        attempt_id: attempt,
        operation: 'terminate',
        expected_json: JSON.stringify({ epoch: this.epoch }),
        requested_at: at,
      });
      this.db.prepare("INSERT OR IGNORE INTO lock_resources(id) VALUES('fixture-execution')").run();
      const token = this.row<{ next_fencing_token: number }>(
        "SELECT next_fencing_token FROM lock_resources WHERE id='fixture-execution'",
      ).next_fencing_token;
      this.insert('resource_leases', {
        id: randomUUID(),
        lock_id: 'fixture-execution',
        resource_id: processResource,
        installation_id: this.installationId,
        run_id: runId,
        attempt_id: attempt,
        mode: 'exclusive',
        supervisor_epoch: this.epoch,
        fencing_token: token,
        acquired_at: at,
        expires_at: new Date(Date.now() + 60000).toISOString(),
      });
      if (plan.check_id === 'be.format.file') {
        for (const kind of ['configuration', 'input', 'installation']) {
          const lockId =
            'backend-' + kind + '-' + digest((expectedContext as BackendContext).repository);
          this.db.prepare('INSERT OR IGNORE INTO lock_resources(id) VALUES(?)').run(lockId);
          const fencing = this.row<{ next_fencing_token: number }>(
            'SELECT next_fencing_token FROM lock_resources WHERE id=?',
            lockId,
          ).next_fencing_token;
          this.insert('resource_leases', {
            id: randomUUID(),
            lock_id: lockId,
            resource_id: processResource,
            installation_id: this.installationId,
            run_id: runId,
            attempt_id: attempt,
            mode: 'shared',
            supervisor_epoch: this.epoch,
            fencing_token: fencing,
            acquired_at: at,
            expires_at: new Date(Date.now() + 180000).toISOString(),
          });
        }
      }
      emit(runId, 'run.started', { startedAt: at });
      emit(runId, 'attempt.started', { checkId: plan.check_id, ordinal: 1 }, attempt);
      return {
        runId,
        attemptId: attempt,
        processResourceId: processResource,
        scratchResourceId: scratchResource,
        terminationIntentId: termination,
        ...(artifactResource ? { artifactResourceId: artifactResource } : {}),
        checkId: plan.check_id,
        ...(plan.check_id === 'studio.fixture'
          ? { scenario: parse(FixtureMode, JSON.parse(plan.parameters_json).scenario) }
          : {}),
        context: expectedContext,
      };
    });
  }
  recordOutput(active: ActiveExecution, channel: 'out' | 'err', text: string): void {
    this.admissionStorage();
    this.transaction((emit) => {
      for (let offset = 0; offset < text.length; offset += 8192)
        emit(
          active.runId,
          'attempt.output',
          { channel, text: text.slice(offset, offset + 8192) },
          active.attemptId,
        );
    });
  }
  confirmScratch(active: ActiveExecution, directory: string, device: string, inode: string): void {
    this.db
      .transaction(() => {
        const resource = this.row<{ state: string; identity_json: string }>(
          'SELECT state,identity_json FROM managed_resources WHERE id=?',
          active.scratchResourceId,
        );
        if (
          resource.state !== 'planned' ||
          (JSON.parse(resource.identity_json) as { directory: string }).directory !== directory
        )
          throw Error('OWNERSHIP_UNKNOWN');
        this.db
          .prepare(
            "UPDATE managed_resources SET state='live',identity_json=?,last_verified_at=? WHERE id=?",
          )
          .run(
            JSON.stringify({ directory, device, inode }),
            new Date().toISOString(),
            active.scratchResourceId,
          );
        this.db
          .prepare(
            "UPDATE resource_intents SET outcome='confirmed' WHERE resource_id=? AND operation='create' AND outcome IS NULL",
          )
          .run(active.scratchResourceId);
      })
      .immediate();
  }
  identify(
    active: ActiveExecution,
    identity: { pid: number; creation: string; epoch: string },
  ): void {
    const run = this.row<RunRow>('SELECT * FROM runs WHERE id=?', active.runId);
    const stored = this.row<PlanRow>('SELECT * FROM plans WHERE id=?', run.plan_id);
    this.authorization(run.initiator_id, this.plan(stored.id, stored.plan_digest), run.approval_id);
    if (
      identity.epoch !== this.epoch ||
      !Number.isInteger(identity.pid) ||
      identity.pid <= 0 ||
      !/^\d+$/.test(identity.creation)
    )
      throw Error('OWNERSHIP_UNKNOWN');
    this.db
      .transaction(() => {
        const resource = this.row<{ state: string; installation_id: string; attempt_id: string }>(
          'SELECT * FROM managed_resources WHERE id=?',
          active.processResourceId,
        );
        if (
          resource.state !== 'planned' ||
          resource.installation_id !== this.installationId ||
          resource.attempt_id !== active.attemptId
        )
          throw Error('OWNERSHIP_UNKNOWN');
        this.db
          .prepare(
            "UPDATE managed_resources SET state='live',identity_json=?,last_verified_at=? WHERE id=?",
          )
          .run(JSON.stringify(identity), new Date().toISOString(), active.processResourceId);
        this.db
          .prepare(
            "UPDATE resource_intents SET outcome='confirmed' WHERE resource_id=? AND operation='create' AND outcome IS NULL",
          )
          .run(active.processResourceId);
      })
      .immediate();
  }
  blockStale(runId: string): RunSnapshot {
    return this.transaction((emit) => {
      const run = this.snapshot(runId);
      if (run.status === 'blocked') return run;
      if (run.status !== 'queued') throw Error('CONFLICT');
      this.db
        .prepare(
          "UPDATE runs SET status='blocked',finished_at=?,cleanup_status='complete',acceptance_json=? WHERE id=?",
        )
        .run(
          new Date().toISOString(),
          JSON.stringify({ accepted: false, outcome: 'PLAN_STALE' }),
          runId,
        );
      emit(runId, 'run.finished', {
        status: 'blocked',
        acceptance: false,
        cleanupStatus: 'complete',
      });
      return this.snapshot(runId);
    });
  }
  cancel(runId: string): RunSnapshot {
    return this.transaction((emit) => {
      const run = this.snapshot(runId);
      if (run.status === 'queued') {
        const at = new Date().toISOString();
        this.db
          .prepare(
            "UPDATE runs SET status='canceled',finished_at=?,cleanup_status='complete',acceptance_json=? WHERE id=?",
          )
          .run(at, JSON.stringify({ accepted: false, outcome: 'canceled-before-launch' }), runId);
        emit(runId, 'run.cancelRequested', { reason: 'human cancellation' });
        emit(runId, 'run.finished', {
          status: 'canceled',
          acceptance: false,
          cleanupStatus: 'complete',
        });
      } else if (run.status === 'running') {
        this.db.prepare("UPDATE runs SET status='cancel-requested' WHERE id=?").run(runId);
        emit(runId, 'run.cancelRequested', { reason: 'human cancellation' });
      }
      return this.snapshot(runId);
    });
  }
  finish(active: ActiveExecution, completion: Completion): RunSnapshot {
    return this.transaction((emit) => {
      const safe = completion.treeEmpty && completion.streamsClosed;
      const current = this.snapshot(active.runId);
      const requestedStatus =
        current.status === 'cancel-requested' && completion.status === 'passed'
          ? 'canceled'
          : completion.status;
      const status =
        requestedStatus === 'passed' &&
        (!safe || !completion.evidenceComplete || completion.exitCode !== 0)
          ? 'unknown'
          : requestedStatus;
      const at = new Date().toISOString();
      this.db
        .prepare(
          'UPDATE attempts SET status=?,finished_at=?,exit_code=?,outcome_kind=?,end_fingerprint=?,result_json=? WHERE id=? AND run_id=?',
        )
        .run(
          status,
          at,
          completion.exitCode,
          completion.outcome,
          'endContext' in completion
            ? completion.endContext
              ? digest(completion.endContext)
              : null
            : digest(active.context),
          JSON.stringify(completion.result),
          active.attemptId,
          active.runId,
        );
      this.db
        .prepare("UPDATE managed_resources SET state='protected',last_verified_at=? WHERE id=?")
        .run(at, active.scratchResourceId);
      if (active.artifactResourceId) {
        this.db
          .prepare("UPDATE managed_resources SET state='protected',last_verified_at=? WHERE id=?")
          .run(at, active.artifactResourceId);
        this.db
          .prepare(
            "UPDATE resource_intents SET outcome='confirmed' WHERE resource_id=? AND operation='create' AND outcome IS NULL",
          )
          .run(active.artifactResourceId);
      }
      for (const artifact of completion.artifacts ?? []) {
        if (
          !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
          artifact.relativePath.includes('..') ||
          artifact.relativePath.includes(':') ||
          artifact.relativePath.startsWith('/') ||
          artifact.relativePath.startsWith('\\')
        )
          throw Error('Invalid artifact metadata');
        this.insert('artifacts', {
          id: artifact.id,
          run_id: active.runId,
          attempt_id: active.attemptId,
          root_id: artifact.rootId,
          relative_path: artifact.relativePath,
          digest: artifact.sha256,
          size_bytes: artifact.bytes,
          kind: artifact.kind,
          redaction_status: 'verified',
          retention_class: 'protected',
          created_at: at,
        });
        this.insert('artifact_availability', {
          artifact_id: artifact.id,
          sequence: 1,
          state: 'available',
          checked_at: at,
          reason: 'verified owned artifact',
        });
      }
      const result = {
        accepted: status === 'passed',
        outcome: completion.outcome,
        evidenceComplete: completion.evidenceComplete,
        result: completion.result,
      };
      this.db
        .prepare(
          'UPDATE runs SET status=?,finished_at=?,cleanup_status=?,acceptance_json=? WHERE id=?',
        )
        .run(
          status,
          at,
          safe ? 'complete' : 'needs-human-review',
          JSON.stringify(result),
          active.runId,
        );
      if (safe) {
        this.db
          .prepare("UPDATE managed_resources SET state='quiescing' WHERE id=?")
          .run(active.processResourceId);
        this.insert('cleanup_actions', {
          id: randomUUID(),
          intent_id: active.terminationIntentId,
          resource_id: active.processResourceId,
          installation_id: this.installationId,
          run_id: active.runId,
          attempt_id: active.attemptId,
          reason: 'verified owned Job and stream closure',
          identity_snapshot: JSON.stringify(
            this.row<{ identity_json: string }>(
              'SELECT identity_json FROM managed_resources WHERE id=?',
              active.processResourceId,
            ),
          ),
          before_json: '{}',
          after_json: '{"active":0,"streamsClosed":true}',
          outcome: 'complete',
          at,
        });
        this.db
          .prepare("UPDATE managed_resources SET state='deleted',last_verified_at=? WHERE id=?")
          .run(at, active.processResourceId);
        this.db
          .prepare(
            "UPDATE resource_leases SET released_at=?,release_reason='owned Job empty and streams closed' WHERE attempt_id=? AND released_at IS NULL",
          )
          .run(at, active.attemptId);
      } else
        this.db
          .prepare("UPDATE managed_resources SET state='needs-human-review' WHERE id=?")
          .run(active.processResourceId);
      emit(
        active.runId,
        'attempt.finished',
        { status, outcomeKind: completion.outcome },
        active.attemptId,
      );
      emit(active.runId, 'run.finished', {
        status,
        acceptance: status === 'passed',
        cleanupStatus: safe ? 'complete' : 'needs-human-review',
      });
      return this.snapshot(active.runId);
    });
  }
  snapshot(id: string): RunSnapshot {
    return this.queries.snapshot(id);
  }
  runInitiator(id: string): string {
    return this.queries.runInitiator(id);
  }
  recentOutputLines(runId: string): { channel: string; text: string }[] {
    return this.queries.recentOutputLines(runId);
  }
  events(runId: string, after: number, limit = 1000): RunEvent[] {
    return this.queries.events(runId, after, limit);
  }
  reconcile(): void {
    const runs = this.db
      .prepare("SELECT id FROM runs WHERE status IN('queued','running','cancel-requested')")
      .all() as { id: string }[];
    for (const run of runs)
      this.transaction((emit) => {
        const attempts = this.db
          .prepare("SELECT id FROM attempts WHERE run_id=? AND status='running'")
          .all(run.id) as { id: string }[];
        const at = new Date().toISOString();
        this.db
          .prepare(
            "UPDATE attempts SET status='interrupted',finished_at=?,outcome_kind='ownership-unverified',result_json='{}' WHERE run_id=? AND status='running'",
          )
          .run(at, run.id);
        this.db
          .prepare(
            'UPDATE runs SET status=\'interrupted\',finished_at=?,cleanup_status=\'needs-human-review\',acceptance_json=\'{"accepted":false,"reason":"restart requires ownership reconciliation"}\' WHERE id=?',
          )
          .run(at, run.id);
        this.db
          .prepare(
            "UPDATE managed_resources SET state='needs-human-review' WHERE run_id=? AND state<>'deleted'",
          )
          .run(run.id);
        for (const attempt of attempts)
          emit(
            run.id,
            'attempt.finished',
            { status: 'interrupted', outcomeKind: 'ownership-unverified' },
            attempt.id,
          );
        emit(run.id, 'run.finished', {
          status: 'interrupted',
          acceptance: false,
          cleanupStatus: 'needs-human-review',
        });
      });
  }
}
