import { acquireRuntimeLease } from './runtime-lease.js';
import { collectFixtureArtifacts } from './fixture-artifacts.js';
export { acquireRuntimeLease };
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import type { FixtureMode, FixtureContext, RunEvent } from '@studio/contracts';
import { fixtureAdmission, sustainedMemoryPressure, type FixtureBudget } from '@studio/engine';
import { migrateOwned } from './migrate.js';
import { ExecutionStore, type RunSnapshot } from './execution-store.js';
import { DurableEvents } from './durable-events.js';
import { BoundedLogs } from './bounded-logs.js';
import { hostMetrics } from './host-metrics.js';
import { EmergencyJournal } from './emergency-journal.js';
import { runtimePaths } from './runtime.js';
import { superviseFixture, type JobExecution } from './supervisor.js';
const sha = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export class FixtureRuntime {
  readonly store: ExecutionStore;
  readonly events: DurableEvents;
  lastAdmission: { budget: FixtureBudget; reason: ReturnType<typeof fixtureAdmission> } | undefined;
  private readonly active = new Map<string, JobExecution>();
  private readonly completions = new Set<Promise<RunSnapshot>>();
  private closing: Promise<void> | undefined;
  private readonly context: FixtureContext;
  private readonly metrics: () => FixtureBudget;
  private constructor(
    private readonly options: {
      directory: string;
      node: string;
      helperManifest: string;
      fixture: string;
      installationId: string;
      metrics?: () => FixtureBudget;
      onOutput?: (runId: string, channel: 'out' | 'err', text: string) => void;
      writeLog?: (file: number, text: string) => void;
    },
    private readonly release: () => Promise<void>,
    private readonly emergency: EmergencyJournal,
  ) {
    this.metrics = options.metrics ?? hostMetrics(options.directory);
    const epoch = randomUUID();
    let hub: DurableEvents | undefined;
    this.store = new ExecutionStore(
      path.join(options.directory, 'studio.db'),
      options.installationId,
      epoch,
      (event: RunEvent) => {
        hub?.publish(event);
      },
    );
    try {
      this.events = new DurableEvents(this.store);
      hub = this.events;
      const helper = JSON.parse(fs.readFileSync(options.helperManifest, 'utf8')) as {
        artifactSha256: string;
      };
      this.context = {
        installationId: options.installationId,
        helperSha256: helper.artifactSha256.toLowerCase(),
        fixtureSha256: sha(options.fixture),
      };
      this.store.reconcile();
    } catch (error) {
      this.store.close();
      throw error;
    }
  }
  static async open(options: {
    directory: string;
    node: string;
    helperManifest: string;
    fixture: string;
    installationId: string;
    migrations: string;
    metrics?: () => FixtureBudget;
    onOutput?: (runId: string, channel: 'out' | 'err', text: string) => void;
    writeLog?: (file: number, text: string) => void;
  }): Promise<FixtureRuntime> {
    const release = await acquireRuntimeLease(options.helperManifest, options.directory);
    let emergency: EmergencyJournal | undefined;
    try {
      emergency = new EmergencyJournal(
        path.join(options.directory, 'emergency.bin'),
        options.installationId,
      );
      await migrateOwned(path.join(options.directory, 'studio.db'), options.migrations);
      return new FixtureRuntime(options, release, emergency);
    } catch (error) {
      try {
        if (emergency) {
          try {
            emergency.record('bootstrap-failure');
          } catch {
            /* Preserve the original failure. */
          } finally {
            emergency.close();
          }
        }
      } finally {
        await release();
      }
      throw error;
    }
  }
  registerHuman(id: string): void {
    this.store.registerHuman(id);
  }
  seal(principal: string, scenario: FixtureMode) {
    return this.store.seal(principal, scenario, this.context);
  }
  run(runId: string, deadlineMs = 5000): Promise<RunSnapshot> {
    if (this.active.size) throw Error('RESOURCE_UNAVAILABLE');
    const budget = this.metrics(),
      reason = fixtureAdmission(budget);
    this.lastAdmission = { budget, reason };
    if (reason !== 'ready') throw Error('RESOURCE_UNAVAILABLE');
    const helper = JSON.parse(fs.readFileSync(this.options.helperManifest, 'utf8')) as {
      artifactSha256: string;
      artifact: string;
    };
    if (
      helper.artifactSha256.toLowerCase() !== this.context.helperSha256 ||
      sha(helper.artifact) !== this.context.helperSha256
    )
      throw Error('PLAN_STALE');
    if (sha(this.options.fixture) !== this.context.fixtureSha256) throw Error('PLAN_STALE');
    const started = performance.now();

    const local = process.env.LOCALAPPDATA;
    if (!local) throw Error('Private runtime missing');
    const directory = path.join(runtimePaths(local).temporary, 'attempt-' + randomUUID());
    const artifactDirectory = path.join(runtimePaths(local).root, 'artifacts', runId);
    const active = this.store.activate(runId, this.context, directory, artifactDirectory);
    let logs: BoundedLogs | undefined;
    let storageFailure = false,
      job: JobExecution;
    try {
      fs.mkdirSync(directory);
      const identity = fs.lstatSync(directory, { bigint: true });
      this.store.confirmScratch(
        active,
        directory,
        identity.dev.toString(),
        identity.ino.toString(),
      );
      const fixture = path.join(directory, 'fixture.cjs');
      fs.copyFileSync(this.options.fixture, fixture);
      logs = new BoundedLogs(
        directory,
        this.options.writeLog
          ? (handle, text) =>
              this.options.writeLog!(
                handle,
                typeof text === 'string' ? text : text.toString('utf8'),
              )
          : undefined,
      );
      job = superviseFixture({
        node: this.options.node,
        helperManifest: this.options.helperManifest,
        directory,
        fixture,
        scenario: active.scenario,
        expectedFixtureSha256: this.context.fixtureSha256,
        epoch: this.store.epoch,
        deadlineMs,
        identified: (identity) => this.store.identify(active, identity),
        output: (channel, text) => {
          try {
            if (!logs) throw Error('Log unavailable');
            logs.write(channel, text);
            this.store.recordOutput(active, channel, text);
            this.options.onOutput?.(runId, channel, text);
          } catch {
            const first = !storageFailure;
            storageFailure = true;
            if (first)
              try {
                this.emergency.record('log-write-failure', runId);
              } catch {
                /* Pending durable state remains uncertain; cancellation still proceeds. */
              }
            this.active.get(runId)?.cancel();
          }
        },
      });
    } catch {
      logs?.close();
      return Promise.resolve(
        this.store.finish(active, {
          status: 'unknown',
          exitCode: null,
          outcome: 'setup-failure',
          treeEmpty: true,
          streamsClosed: true,
          evidenceComplete: false,
          result: {},
        }),
      );
    }
    this.active.set(runId, job);
    const pressure: { lowSince: number | null } = { lowSince: null };
    const monitor = setInterval(() => {
      try {
        if (sustainedMemoryPressure(pressure, this.metrics().availableMemory, performance.now()))
          job.cancel();
      } catch {
        job.cancel();
      }
    }, 5000);
    const completion = job.done
      .then(
        async (result) => {
          try {
            logs?.close();
          } catch {
            storageFailure = true;
          }
          const {
            evidence,
            evidenceComplete,
            artifacts,
            storageFailure: artifactFailure,
          } = await collectFixtureArtifacts(
            directory,
            artifactDirectory,
            runId,
            active.scenario,
            logs?.names ?? [],
          );
          storageFailure ||= artifactFailure;
          let status: 'passed' | 'failed' | 'canceled' | 'unknown';
          if (result.reason === 'cancel') status = 'canceled';
          else if (
            result.reason !== 'exit' ||
            storageFailure ||
            !result.outputComplete ||
            !evidenceComplete
          )
            status = 'unknown';
          else status = result.exitCode === 0 ? 'passed' : 'failed';
          return this.store.finish(active, {
            status,
            exitCode: result.exitCode,
            outcome: storageFailure
              ? 'storage-failure'
              : result.reason === 'exit'
                ? evidenceComplete
                  ? 'fixture-result'
                  : 'evidence-incomplete'
                : result.reason,
            treeEmpty: result.treeEmpty,
            streamsClosed: result.streamsClosed,
            evidenceComplete: evidenceComplete && result.outputComplete && !storageFailure,
            result: {
              evidence,
              outputComplete: result.outputComplete,
              executionElapsedMs: performance.now() - started,
              resources: result.resources ?? null,
            },
            artifacts,
          });
        },
        () =>
          this.store.finish(active, {
            status: 'unknown',
            exitCode: null,
            outcome: 'launch-failure',
            treeEmpty: false,
            streamsClosed: false,
            evidenceComplete: false,
            result: {},
          }),
      )
      .catch((error) => {
        try {
          this.emergency.record('execution-write-failure', runId);
        } catch {
          /* Durable nonterminal state remains available for reconciliation. */
        }
        throw error;
      })
      .finally(() => {
        clearInterval(monitor);
        logs?.close();
        this.active.delete(runId);
        this.completions.delete(completion);
      });
    this.completions.add(completion);
    return completion;
  }

  cancel(runId: string): RunSnapshot {
    try {
      return this.store.cancel(runId);
    } catch (error) {
      try {
        this.emergency.record('execution-write-failure', runId);
      } catch {}
      throw error;
    } finally {
      this.active.get(runId)?.cancel();
    }
  }
  close(): Promise<void> {
    if (!this.closing) this.closing = this.shutdown();
    return this.closing;
  }
  private async shutdown(): Promise<void> {
    let persistenceFailed = false;
    for (const [runId, job] of this.active) {
      try {
        this.store.cancel(runId);
      } catch {
        persistenceFailed = true;
      }
      job.cancel();
    }
    try {
      const queued = this.store.db
        .prepare("SELECT id FROM runs WHERE status='queued' LIMIT 100")
        .all() as { id: string }[];
      for (const run of queued) this.store.cancel(run.id);
    } catch {
      persistenceFailed = true;
    }
    const pending = await Promise.allSettled([...this.completions]);
    this.events.closeAll();
    try {
      this.store.close();
    } finally {
      try {
        this.emergency.close();
      } finally {
        await this.release();
      }
    }
    if (persistenceFailed || pending.some((result) => result.status === 'rejected'))
      throw Error('Persistence incomplete; reconciliation required');
  }
}
