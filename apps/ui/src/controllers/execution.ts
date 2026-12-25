import type { ExecutionPlan as Plan, RunSnapshot } from '@studio/contracts';
import type { HttpClient } from '../api/http.js';

export type RunSnapshotView = RunSnapshot & { blocked?: string | null };

const OUTPUT_CAP = 200_000;

export async function inspectPlan(client: HttpClient, scenario: string): Promise<Plan> {
  return client.request<Plan>(
    '/plans',
    scenario === 'be.format.file'
      ? { schemaVersion: 1, checkId: 'be.format.file' }
      : { schemaVersion: 1, scenario },
  );
}

export async function authorizeAndRun(client: HttpClient, plan: Plan): Promise<RunSnapshotView> {
  const approval = await client.request<{ approvalId: string }>('/approvals', {
    schemaVersion: 1,
    planId: plan.id,
    planDigest: plan.digest,
  });
  const created = await client.request<{ run: RunSnapshotView }>(
    '/runs',
    {
      schemaVersion: 1,
      planId: plan.id,
      planDigest: plan.digest,
      approvalId: approval.approvalId,
    },
    { 'Idempotency-Key': crypto.randomUUID() },
  );
  return created.run;
}

export async function cancelRun(client: HttpClient, runId: string): Promise<RunSnapshotView> {
  return client.request<RunSnapshotView>('/runs/' + runId + '/cancel', {
    schemaVersion: 1,
    reason: 'human cancellation',
  });
}

export async function loadRunSnapshot(
  client: HttpClient,
  runId: string,
): Promise<{ run: RunSnapshotView; output: string }> {
  const run = await client.request<RunSnapshotView>('/runs/' + runId);
  const logs = await client.request<{ lines: { text: string }[] }>('/runs/' + runId + '/output');
  const output = logs.lines
    .map((line) => line.text)
    .join('')
    .slice(-OUTPUT_CAP);
  return { run, output };
}

export function appendOutput(current: string, text: string): string {
  return (current + text).slice(-OUTPUT_CAP);
}
