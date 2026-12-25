import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { parse, FixtureMode } from '@studio/contracts';
import { runtimePaths } from './runtime.js';
import { HelperFrames, RedactedOutput } from './output.js';
export interface JobIdentity {
  pid: number;
  creation: string;
  epoch: string;
}
export interface JobResult {
  exitCode: number | null;
  treeEmpty: boolean;
  streamsClosed: boolean;
  outputComplete: boolean;
  reason: 'exit' | 'cancel' | 'timeout' | 'output-limit' | 'protocol-error';
  resources?: {
    peakJobBytes: number;
    user100ns: number;
    kernel100ns: number;
    totalProcesses: number;
    maxActiveProcesses: number;
    limitTerminated: number;
    processLimitHits: number;
  };
}
export interface JobExecution {
  done: Promise<JobResult>;
  cancel: () => void;
}
interface BaseJobSpec {
  node: string;
  helperManifest: string;
  directory: string;
  epoch: string;
  deadlineMs: number;
  outputLimit?: number;
  identified: (identity: JobIdentity) => void;
  output: (channel: 'out' | 'err', text: string) => void;
}
interface FormatJobSpec extends BaseJobSpec {
  format: true;
  cli: string;
  repository: string;
  inputsManifest: string;
  manifestSha256: string;
}
export function superviseFixture(
  spec: BaseJobSpec & {
    fixture: string;
    scenario: string;
    expectedFixtureSha256?: string;
  },
): JobExecution {
  return superviseJob(spec);
}
export function superviseBackend(spec: FormatJobSpec): JobExecution {
  return superviseJob(spec);
}
function superviseJob(spec: Parameters<typeof superviseFixture>[0] | FormatJobSpec): JobExecution {
  const format = 'format' in spec;
  if (!format) parse(FixtureMode, spec.scenario);
  const local = process.env.LOCALAPPDATA;
  if (!local) throw Error('Private runtime missing');
  const root = runtimePaths(local).root;
  if (
    path.resolve(spec.node).toLowerCase() !==
    path.join(root, 'tools/node/22.24.0/node.exe').toLowerCase()
  )
    throw Error('Runtime mismatch');
  const within = (base: string, file: string) => {
    const relative = path.relative(base, path.resolve(file));
    if (
      !relative ||
      relative.startsWith('..') ||
      path.isAbsolute(relative) ||
      file.includes(':', 3)
    )
      throw Error('Private path required');
    let current = path.resolve(file);
    while (current !== path.dirname(current)) {
      if (fs.lstatSync(current).isSymbolicLink()) throw Error('Linked process path');
      current = path.dirname(current);
    }
  };
  within(path.join(root, 'tools/windows-job-host'), spec.helperManifest);
  within(path.join(root, 'tmp'), spec.directory);
  if (format) {
    if (spec.deadlineMs !== 120000) throw Error('Fixed Backend deadline required');
    within(spec.directory, spec.inputsManifest);
    if (!/^[a-f0-9]{64}$/.test(spec.manifestSha256)) throw Error('Invalid Backend manifest digest');
    if (
      path.resolve(spec.cli) !==
      path.join(path.resolve(spec.repository), 'node_modules/prettier/bin/prettier.cjs')
    )
      throw Error('Fixed Backend formatter required');
  } else {
    if (path.resolve(spec.fixture) !== path.join(path.resolve(spec.directory), 'fixture.cjs'))
      throw Error('Fixed fixture path required');
    within(spec.directory, spec.fixture);
    if (spec.deadlineMs < 100 || spec.deadlineMs > 30000) throw Error('Invalid fixture deadline');
  }
  const manifest = JSON.parse(fs.readFileSync(spec.helperManifest, 'utf8')) as {
    protocolVersion: number;
    artifact: string;
    artifactSha256: string;
  };
  within(path.join(root, 'tools/windows-job-host'), manifest.artifact);
  if (fs.statSync(manifest.artifact).size > 1048576) throw Error('Helper size limit');
  const digest = createHash('sha256');
  const artifact = fs.readFileSync(manifest.artifact);
  digest.update(artifact);
  if (
    manifest.protocolVersion !== 2 ||
    digest.digest('hex').toUpperCase() !== manifest.artifactSha256
  )
    throw Error('Helper provenance mismatch');
  const fixtureDigest =
    (format ? spec.manifestSha256 : spec.expectedFixtureSha256) ??
    createHash('sha256')
      .update(fs.readFileSync(format ? spec.inputsManifest : spec.fixture))
      .digest('hex');
  if (!/^[a-f0-9]{64}$/.test(fixtureDigest)) throw Error('Invalid fixed fixture digest');
  const child = spawn(
    manifest.artifact,
    format
      ? [
          spec.node,
          spec.cli,
          spec.directory,
          'format',
          spec.repository,
          spec.inputsManifest,
          fixtureDigest,
        ]
      : [spec.node, spec.fixture, spec.directory, 'stream', spec.scenario, fixtureDigest],
    { stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true },
  );
  let reason: JobResult['reason'] = 'exit',
    identitySeen = false,
    finished = false,
    exitCode: number | null = null,
    treeEmpty = false,
    streamsClosed = false,
    stderrBytes = 0,
    cancelSent = false;
  let timer: ReturnType<typeof setTimeout>;
  let resources: JobResult['resources'];
  const cancel = () => {
    if (!cancelSent && !finished && child.stdin.writable) {
      cancelSent = true;
      child.stdin.write('cancel\n');
    }
  };
  const quota = { remaining: (spec.outputLimit ?? 64 * 1024 * 1024) - 256 };
  const output = {
    out: new RedactedOutput((text) => spec.output('out', text), spec.outputLimit, quota),
    err: new RedactedOutput((text) => spec.output('err', text), spec.outputLimit, quota),
  };
  const fail = () => {
    reason = 'protocol-error';
    child.stdin.end();
  };
  const parser = new HelperFrames((line) => {
    if (finished) throw Error('Frame after completion');
    const identity =
      /^assigned:pid=(\d+),creation=(\d+),member=True,jobHandleInherited=False$/.exec(line);
    if (identity) {
      if (identitySeen) throw Error('Duplicate identity');
      spec.identified({ pid: Number(identity[1]), creation: identity[2]!, epoch: spec.epoch });
      identitySeen = true;
      if (!cancelSent) child.stdin.write('resume\n');
      return;
    }
    if (/^ready:\d+$/.test(line)) {
      if (!identitySeen) throw Error('Missing durable identity');
      return;
    }
    const stream = /^stream:(out|err):([A-Za-z0-9+/]*={0,2})$/.exec(line);
    if (stream) {
      if (!identitySeen) throw Error('Stream before ownership');
      const channel = stream[1] as 'out' | 'err';
      const bytes = Buffer.from(stream[2]!, 'base64');
      if (bytes.length > 4096) throw Error('Stream frame too large');
      output[channel].push(bytes);
      if (output[channel].incomplete) {
        reason = 'output-limit';
        cancel();
      }
      return;
    }
    const end =
      /^finished:forced=(True|False),active=(\d+),exit=(\d+),reason=(\d+),streams=(True|False)(?:,peakJobBytes=(\d+),user100ns=(\d+),kernel100ns=(\d+),processes=(\d+),processLimit=(\d+),limitTerminated=(\d+),processLimitHits=(\d+))?$/.exec(
        line,
      );
    if (end) {
      finished = true;
      treeEmpty = end[2] === '0';
      streamsClosed = end[5] === 'True';
      exitCode = Number(end[3]);
      if (end[6])
        resources = {
          peakJobBytes: Number(end[6]),
          user100ns: Number(end[7]),
          kernel100ns: Number(end[8]),
          totalProcesses: Number(end[9]),
          maxActiveProcesses: Number(end[10]),
          limitTerminated: Number(end[11]),
          processLimitHits: Number(end[12]),
        };
      return;
    }
    throw Error('Unknown helper frame');
  });
  const done = new Promise<JobResult>((resolve, reject) => {
    timer = setTimeout(() => {
      if (reason === 'exit') reason = 'timeout';
      cancel();
    }, spec.deadlineMs);
    child.stdout.on('data', (chunk: Buffer) => {
      try {
        parser.push(chunk);
      } catch {
        fail();
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > 4096) fail();
    });
    child.stdin.on('error', () => {
      if (!finished && reason === 'exit') reason = 'protocol-error';
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', () => {
      clearTimeout(timer);
      try {
        parser.finish();
        output.out.finish();
        output.err.finish();
      } catch {
        reason = 'protocol-error';
      }
      resolve({
        exitCode,
        treeEmpty: finished && treeEmpty,
        streamsClosed: finished && streamsClosed,
        outputComplete: !output.out.incomplete && !output.err.incomplete,
        reason,
        ...(resources ? { resources } : {}),
      });
    });
  });
  return {
    done,
    cancel: () => {
      if (reason === 'exit') reason = 'cancel';
      cancel();
    },
  };
}
