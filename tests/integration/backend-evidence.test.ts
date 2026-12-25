import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { collectBackendArtifacts } from '../../packages/platform-node/src/backend-artifacts.js';
import { backendFixture } from '../helpers/backend-fixture.mjs';

it('G12 coordinator refuses missing output, input provenance or complete streams even with exit zero', async () => {
  const fixture = await backendFixture();
  const capture = await fixture.repository.capture();
  for (const scenario of [
    'missing-output',
    'missing-provenance',
    'modified-provenance',
    'incomplete-output',
  ] as const) {
    const directory = fs.mkdtempSync(path.join(fixture.state, 'evidence-'));
    const destination = path.join(fixture.state, scenario);
    if (scenario !== 'missing-provenance')
      fs.writeFileSync(path.join(directory, 'format-inputs.txt'), 'controlled-negative-fixture\n');
    const completion = await collectBackendArtifacts({
      repository: fixture.repository,
      context: capture.context,
      expectedInputManifestSha256:
        scenario === 'modified-provenance'
          ? '0'.repeat(64)
          : createHash('sha256').update('controlled-negative-fixture\n').digest('hex'),
      inputDrift: () => false,
      inputs: capture.inputs,
      node: process.execPath,
      cli: capture.cli,
      directory,
      destination,
      runId: scenario,
      logs: [],
      stdout:
        scenario === 'missing-output'
          ? ''
          : 'Checking formatting...\nAll matched files use Prettier code style!\n',
      stderr: '',
      parserOutputComplete: true,
      storageFailure: false,
      job: {
        exitCode: 0,
        reason: 'exit',
        treeEmpty: true,
        streamsClosed: true,
        outputComplete: scenario !== 'incomplete-output',
      },
      startedAt: new Date().toISOString(),
      elapsedMs: 1,
    });
    expect(completion.status).toBe('unknown');
    expect(completion.outcome).toBe('evidence-incomplete');
    expect(JSON.parse(fs.readFileSync(path.join(destination, 'result.json'), 'utf8')).status).toBe(
      'unknown',
    );
  }
}, 30000);
