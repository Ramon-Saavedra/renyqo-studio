import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
export const fingerprintLock = (root) =>
  createHash('sha256')
    .update(fs.readFileSync(path.join(root, 'pnpm-lock.yaml')))
    .digest('hex');
export function verifyFrozenLock(root, attestation) {
  const expected = JSON.parse(fs.readFileSync(attestation, 'utf8'));
  if (
    expected.schemaVersion !== 1 ||
    expected.workspaceRoot !== root ||
    expected.lockSha256 !== fingerprintLock(root)
  )
    throw Error('Workspace lock fingerprint mismatch; explicit frozen install required');
}

export const workspacePackages = [
  'packages/contracts',
  'packages/engine',
  'packages/platform-node',
  'apps/runner',
];
export function runtimeInputFiles(root) {
  const inputs = [
    'package.json',
    'tsconfig.json',
    'tsconfig.base.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    '.npmrc',
  ];
  function walk(relative) {
    for (const name of fs.readdirSync(path.join(root, relative)).sort()) {
      const child = path.join(relative, name),
        stat = fs.lstatSync(path.join(root, child));
      if (stat.isSymbolicLink()) throw Error('Linked source input denied');
      if (stat.isDirectory()) walk(child);
      else inputs.push(child);
    }
  }
  for (const name of workspacePackages) {
    inputs.push(name + '/package.json', name + '/tsconfig.json');
    walk(name + '/src');
  }
  for (const name of ['scripts', 'migrations', 'native/windows-job-host']) walk(name);
  for (const name of [
    'apps/ui/package.json',
    'apps/ui/tsconfig.json',
    'apps/ui/index.html',
    'apps/ui/vite.config.mjs',
  ])
    inputs.push(name);
  walk('apps/ui/src');
  return inputs.sort();
}
export function sourceFingerprint(root) {
  const hash = createHash('sha256');
  for (const relative of runtimeInputFiles(root)) {
    hash.update(relative.replaceAll('\\', '/'));
    hash.update('\0');
    hash.update(fs.readFileSync(path.join(root, relative)));
    hash.update('\0');
  }
  return hash.digest('hex');
}
export function privateBuild(root, privateRoot) {
  const manifest = JSON.parse(fs.readFileSync(path.join(privateRoot, 'config/build.json'), 'utf8'));
  if (manifest.sourceDigest !== sourceFingerprint(root))
    throw Error('Build source fingerprint mismatch; rebuild required');
  const relative = path.relative(path.join(privateRoot, 'artifacts/builds'), manifest.buildRoot);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative))
    throw Error('Invalid private build path');
  return manifest;
}
