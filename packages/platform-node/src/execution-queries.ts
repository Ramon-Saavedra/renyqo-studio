import type Database from 'better-sqlite3';
import { parse, RunSnapshot as SnapshotSchema, RunEvent as EventSchema } from '@studio/contracts';
import type { RunSnapshot, RunEvent } from '@studio/contracts';

/** Reads share the writer's connection so transactional snapshots see uncommitted local changes. */
export class ExecutionQueries {
  constructor(private readonly db: Database.Database) {}

  snapshot(id: string): RunSnapshot {
    const row = this.db
      .prepare('SELECT status,cleanup_status,last_sequence,acceptance_json FROM runs WHERE id=?')
      .get(id) as
      | { status: string; cleanup_status: string; last_sequence: number; acceptance_json: string }
      | undefined;
    if (!row) throw Error('NOT_FOUND');
    return parse(SnapshotSchema, {
      id,
      status: row.status,
      cleanupStatus: row.cleanup_status,
      lastSequence: row.last_sequence,
      result: JSON.parse(row.acceptance_json),
    });
  }

  runInitiator(id: string): string {
    const row = this.db.prepare('SELECT initiator_id FROM runs WHERE id=?').get(id) as
      { initiator_id: string } | undefined;
    if (!row) throw Error('NOT_FOUND');
    return row.initiator_id;
  }

  recentOutputLines(runId: string): { channel: string; text: string }[] {
    const rows = this.db
      .prepare(
        "SELECT payload_json FROM run_events WHERE run_id=? AND type='attempt.output' ORDER BY seq DESC LIMIT 100",
      )
      .all(runId) as { payload_json: string }[];
    return rows
      .reverse()
      .map((row) => JSON.parse(row.payload_json) as { channel: string; text: string });
  }

  events(runId: string, after: number, limit = 1000): RunEvent[] {
    if (
      !Number.isSafeInteger(after) ||
      after < 0 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 1000 ||
      after > this.snapshot(runId).lastSequence
    )
      throw Error('SNAPSHOT_REQUIRED');
    const rows = this.db
      .prepare('SELECT * FROM run_events WHERE run_id=? AND seq>? ORDER BY seq LIMIT ?')
      .all(runId, after, limit) as {
      run_id: string;
      seq: number;
      at: string;
      type: RunEvent['type'];
      attempt_id: string | null;
      payload_json: string;
    }[];
    return rows.map((row) =>
      parse(EventSchema, {
        schemaVersion: 1,
        runId: row.run_id,
        sequence: row.seq,
        at: row.at,
        type: row.type,
        ...(row.attempt_id ? { attemptId: row.attempt_id } : {}),
        payload: JSON.parse(row.payload_json),
      }),
    );
  }
}
