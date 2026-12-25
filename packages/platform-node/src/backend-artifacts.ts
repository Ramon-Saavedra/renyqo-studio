import fs from 'node:fs';
import path from 'node:path';
import { classifyBackendFormat, canonicalJson } from '@studio/engine';
import type { BackendContext } from '@studio/contracts';
import { BackendRepository, fileDigest, type RepositoryInput } from './backend-repository.js';
import { publishArtifacts } from './fixture-artifacts.js';
import type { JobResult } from './supervisor.js';

/** A formatter cannot author its acceptance record; the coordinator owns this evidence. */
export async function collectBackendArtifacts(options: {
  repository: BackendRepository;
  context: BackendContext;
  node: string;
  cli: string;
  inputs: RepositoryInput[];
  expectedInputManifestSha256: string;
  inputDrift: () => boolean;
  directory: string;
  destination: string;
  runId: string;
  logs: readonly string[];
  stdout: string;
  stderr: string;
  parserOutputComplete: boolean;
  storageFailure: boolean;
  job: JobResult;
  startedAt: string;
  elapsedMs: number;
}) {
  const collectionStarted = performance.now();
  let endContext: BackendContext | null = null;
  try {
    endContext = (await options.repository.capture()).context;
  } catch {
    // Unknown or changed inputs invalidate acceptance, while original evidence remains immutable.
  }
  let inputManifestSha256: string | null = null;
  try {
    inputManifestSha256 = fileDigest(path.join(options.directory, 'format-inputs.txt'));
  } catch {
    // Missing required input provenance is incomplete evidence.
  }
  const unchanged =
    endContext !== null &&
    canonicalJson(endContext) === canonicalJson(options.context) &&
    !options.inputDrift();
  const privateCache = path.join(options.directory, 'prettier/.prettier-cache');
  let noCacheCreated = false;
  try {
    fs.lstatSync(path.dirname(privateCache));
  } catch (error) {
    noCacheCreated = error instanceof Error && 'code' in error && error.code === 'ENOENT';
  }
  const expectedScratchEntries = new Set([...options.logs, 'format-inputs.txt']);
  noCacheCreated &&= fs
    .readdirSync(options.directory)
    .every((name) => expectedScratchEntries.has(name));
  const complete =
    noCacheCreated &&
    inputManifestSha256 !== null &&
    inputManifestSha256 === options.expectedInputManifestSha256 &&
    options.job.outputComplete &&
    options.parserOutputComplete &&
    !options.storageFailure &&
    options.job.treeEmpty &&
    options.job.streamsClosed;
  const classification = classifyBackendFormat({
    exitCode: options.job.exitCode,
    stdout: options.stdout,
    stderr: options.stderr,
    complete,
    unchanged,
    reason: options.job.reason,
  });
  const evidence = {
    schemaVersion: 1,
    adapter: 'be.format.file@1',
    parserVersion: 1,
    scope: ['src/main.ts'],
    context: options.context,
    endContext,
    inputs: options.inputs,
    inputManifestSha256,
    inputsChangedDuringExecution: !unchanged,
    command: {
      executable: options.node,
      arguments: [options.cli, '--check', 'src/main.ts'],
      cwd: options.context.repository,
    },
    startedAt: options.startedAt,
    completedAt: new Date().toISOString(),
    executionPhaseElapsedMs: options.elapsedMs,
    elapsedMs: options.elapsedMs + performance.now() - collectionStarted,
    exitCode: options.job.exitCode,
    executionReason: options.job.reason,
    ...classification,
    stdout: options.stdout,
    stderr: options.stderr,
    evidenceComplete: complete && unchanged,
    cleanup: { treeEmpty: options.job.treeEmpty, streamsClosed: options.job.streamsClosed },
    resources: options.job.resources ?? null,
    resourcePolicy: {
      admissionCpuTokens: 1,
      enforcedJobMemoryBytes: 512 * 1024 ** 2,
      executionTimeoutMs: 120000,
    },
    cachePolicy: {
      version: 2,
      enabled: false,
      nodeCompilationCache: 'disabled',
      derivedEnvironment: { CACHE_DIR: options.directory, NODE_DISABLE_COMPILE_CACHE: '1' },
      expectedLookup: privateCache,
      noCacheCreated,
      backend: options.context.backendCache,
    },
  };
  let writeFailed = false;
  try {
    fs.writeFileSync(
      path.join(options.directory, 'result.json'),
      JSON.stringify(evidence, null, 2) + '\n',
      { flag: 'wx' },
    );
  } catch {
    writeFailed = true;
  }
  const publication = await publishArtifacts(
    options.directory,
    options.destination,
    options.runId,
    [...options.logs, 'format-inputs.txt'],
  );
  return {
    status:
      writeFailed || publication.storageFailure ? ('unknown' as const) : classification.status,
    outcome: writeFailed || publication.storageFailure ? 'storage-failure' : classification.outcome,
    evidenceComplete: evidence.evidenceComplete && !writeFailed && !publication.storageFailure,
    result: evidence,
    endContext,
    artifacts: publication.artifacts,
  };
}
