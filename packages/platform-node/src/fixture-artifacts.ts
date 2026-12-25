import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { parse, FixtureResult } from '@studio/contracts';
import type { FixtureMode } from '@studio/contracts';
import type { Completion } from './execution-store.js';

/** Called after Job/stream closure and the durable artifact intent, before terminal commit. */
export async function collectFixtureArtifacts(
  directory: string,
  destinationDirectory: string,
  runId: string,
  scenario: FixtureMode,
  logNames: readonly string[],
) {
  let evidence: unknown = null;
  let evidenceComplete = false;
  const file = path.join(directory, 'result.json');
  if (fs.existsSync(file)) {
    try {
      const identity = fs.lstatSync(file);
      if (
        !identity.isFile() ||
        identity.isSymbolicLink() ||
        identity.nlink !== 1 ||
        identity.size > 32768
      )
        throw Error('Result identity invalid');
      const value = parse(FixtureResult, JSON.parse(fs.readFileSync(file, 'utf8')));
      evidence = value;
      evidenceComplete = value.scenario === scenario;
    } catch {
      evidenceComplete = false;
    }
  }
  return {
    evidence,
    evidenceComplete,
    ...(await publishArtifacts(directory, destinationDirectory, runId, logNames)),
  };
}

export async function publishArtifacts(
  directory: string,
  destinationDirectory: string,
  runId: string,
  logNames: readonly string[],
) {
  const artifacts: NonNullable<Completion['artifacts']>[number][] = [];
  let storageFailure = false;
  try {
    fs.mkdirSync(destinationDirectory);
    for (const name of [...logNames, 'result.json']) {
      const kind = name === 'result.json' || name === 'format-inputs.txt' ? 'result' : 'log';
      const source = path.join(directory, name);
      if (!fs.existsSync(source)) continue;
      const stat = fs.lstatSync(source);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.nlink !== 1 ||
        stat.size > 64 * 1024 * 1024
      )
        throw Error('Invalid artifact identity');
      const destination = path.join(destinationDirectory, name);
      fs.renameSync(source, destination);
      const hash = createHash('sha256');
      for await (const chunk of fs.createReadStream(destination, { highWaterMark: 65536 }))
        hash.update(chunk);
      artifacts.push({
        id: randomUUID(),
        rootId: 'artifacts',
        relativePath: runId + '/' + name,
        sha256: hash.digest('hex'),
        bytes: stat.size,
        kind,
      });
    }
  } catch {
    storageFailure = true;
  }
  return { artifacts, storageFailure };
}
