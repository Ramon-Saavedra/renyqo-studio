import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { privateBuild } from './workspace.mjs';

const wrongNode = Object.freeze({
  executable: 'C:/Program Files/nodejs/node.exe',
  version: 'v24.14.0',
  sha256: '63c259c81e5d472b5f11c8d506070130cb04a1ecf84b80377a34ed6ec9048088',
  source: 'https://nodejs.org/dist/v24.14.0/SHASUMS256.txt',
  purpose: 'Negative version-mismatch fixture only',
});

function verifiedFile(file, expected) {
  let current = path.resolve(file);
  while (current !== path.dirname(current)) {
    if (fs.lstatSync(current).isSymbolicLink()) throw Error('Linked test control denied');
    current = path.dirname(current);
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1)
    throw Error('Test control must be a regular private/provenance-verified file');
  const hash = createHash('sha256');
  const descriptor = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(65536);
    let length;
    while ((length = fs.readSync(descriptor, buffer)) > 0) hash.update(buffer.subarray(0, length));
  } finally {
    fs.closeSync(descriptor);
  }
  if (hash.digest('hex') !== expected.toLowerCase()) throw Error('Test control integrity mismatch');
}

export function negativeRuntimeFixture() {
  // The existing executable is verified against the official distribution before it is executed.
  verifiedFile(wrongNode.executable, wrongNode.sha256);
  const result = spawnSync(wrongNode.executable, ['--version'], {
    shell: false,
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 4096,
  });
  if (result.error || result.status !== 0 || result.stdout.toString().trim() !== wrongNode.version)
    throw Error('Negative runtime provenance/version mismatch');
  return wrongNode;
}

export function testControlEnvironment(root, toolchain, command, selected) {
  if (!['test:unit', 'test:windows'].includes(command)) return {};
  const build = privateBuild(root, toolchain.root);
  if (!build.helper) throw Error('Helper build required before fixture tests');
  const manifestPath = path.join(path.dirname(build.helper.artifact), 'manifest.json');
  const relative = path.relative(path.join(toolchain.root, 'tools/windows-job-host'), manifestPath);
  if (relative.startsWith('..') || path.isAbsolute(relative) || !relative)
    throw Error('Private helper manifest required');
  const helper = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (
    helper.protocolVersion !== 2 ||
    helper.artifact !== build.helper.artifact ||
    helper.artifactSha256 !== build.helper.artifactSha256
  )
    throw Error('Helper manifest provenance mismatch');
  verifiedFile(helper.artifact, helper.artifactSha256);
  verifiedFile(path.join(root, 'native/windows-job-host/JobHost.cs'), helper.sourceSha256);
  verifiedFile(path.join(root, 'native/windows-job-host/build.ps1'), helper.buildScriptSha256);
  const env = {
    STUDIO_TEST_TMP: path.join(toolchain.root, 'tmp'),
    STUDIO_JOB_MANIFEST: manifestPath,
  };
  if (
    command === 'test:unit' &&
    (!selected || selected === 'tests/integration/toolchain-negatives.test.ts')
  )
    env.STUDIO_WRONG_NODE = negativeRuntimeFixture().executable;
  return env;
}
