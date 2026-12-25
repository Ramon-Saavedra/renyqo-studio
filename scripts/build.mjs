import { isolateSvelte } from './isolate-svelte.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveToolchain } from './toolchain.mjs';
import {
  verifyFrozenLock,
  sourceFingerprint,
  runtimeInputFiles,
  workspacePackages,
} from './workspace.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== '--typecheck'))
  throw Error('Invalid build arguments');
const tools = await resolveToolchain();
verifyFrozenLock(root, path.join(tools.root, 'config/workspace.json'));
const sourceDigest = sourceFingerprint(root);
const buildRoot = path.join(tools.root, 'artifacts/builds', randomUUID());
fs.mkdirSync(buildRoot, { recursive: true });
fs.writeFileSync(
  path.join(buildRoot, 'owner.json'),
  JSON.stringify({
    installation: JSON.parse(
      fs.readFileSync(path.join(tools.root, 'config/installation.json'), 'utf8'),
    ).installationId,
    purpose: 'studio-build',
    sourceDigest,
  }),
);
// A private mirror keeps tsc output and incremental state outside the checkout.
for (const relative of runtimeInputFiles(root)) {
  const target = path.join(buildRoot, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(root, relative), target);
}
const links = [];
function link(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const resolved = fs.realpathSync(source);
  fs.symlinkSync(resolved, target, 'junction');
  links.push({ target, source: resolved });
}
link(path.join(root, 'node_modules/@types'), path.join(buildRoot, 'node_modules/@types'));
for (const name of workspacePackages) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, name, 'package.json'), 'utf8'));
  for (const dependency of Object.keys(pkg.dependencies ?? {})) {
    const internal = workspacePackages.find(
      (candidate) =>
        JSON.parse(fs.readFileSync(path.join(root, candidate, 'package.json'), 'utf8')).name ===
        dependency,
    );
    link(
      internal ? path.join(buildRoot, internal) : path.join(root, name, 'node_modules', dependency),
      path.join(buildRoot, name, 'node_modules', dependency),
    );
  }
}
const ui = JSON.parse(fs.readFileSync(path.join(root, 'apps/ui/package.json'), 'utf8'));
for (const dependency of Object.keys({ ...ui.dependencies, ...ui.devDependencies }).filter(
  (dependency) => dependency !== 'svelte',
))
  link(
    dependency === '@studio/contracts'
      ? path.join(buildRoot, 'packages/contracts')
      : path.join(root, 'apps/ui/node_modules', dependency),
    path.join(buildRoot, 'apps/ui/node_modules', dependency),
  );
const isolatedSvelte = isolateSvelte(root, path.join(buildRoot, 'apps/ui'));
const compiler = spawnSync(
  tools.tools[0].executable,
  [path.join(root, 'node_modules/typescript/bin/tsc'), '-b', buildRoot],
  { shell: false, windowsHide: true, timeout: 60000, maxBuffer: 1048576, cwd: buildRoot },
);
process.stdout.write(compiler.stdout ?? '');
process.stderr.write(compiler.stderr ?? '');
if (compiler.status !== 0) throw Error('Private TypeScript build failed');
const semantic = spawnSync(
  tools.tools[0].executable,
  [
    path.join(root, 'node_modules/svelte-check/bin/svelte-check'),
    '--workspace',
    path.join(buildRoot, 'apps/ui'),
    '--tsconfig',
    path.join(buildRoot, 'apps/ui/tsconfig.json'),
    '--fail-on-warnings',
  ],
  { shell: false, windowsHide: true, timeout: 60000, maxBuffer: 1048576, cwd: buildRoot },
);
process.stdout.write(semantic.stdout ?? '');
process.stderr.write(semantic.stderr ?? '');
isolatedSvelte.verifySourceUnchanged();
if (semantic.status !== 0) throw Error('Svelte semantic check failed');
const vite = spawnSync(
  tools.tools[0].executable,
  [
    path.join(root, 'apps/ui/node_modules/vite/bin/vite.js'),
    'build',
    path.join(buildRoot, 'apps/ui'),
    '--config',
    path.join(buildRoot, 'apps/ui/vite.config.mjs'),
    '--outDir',
    path.join(buildRoot, 'apps/ui/dist'),
  ],
  { shell: false, windowsHide: true, timeout: 60000, maxBuffer: 1048576, cwd: buildRoot },
);
process.stdout.write(vite.stdout ?? '');
process.stderr.write(vite.stderr ?? '');
if (vite.status !== 0) throw Error('UI production build failed');
const manifest = {
  schemaVersion: 1,
  buildRoot,
  sourceDigest,
  links,
  builtAt: new Date().toISOString(),
};
if (process.argv[2] !== '--typecheck') {
  const helper = spawnSync(
    path.join(
      process.env.SystemRoot ?? 'C:/Windows',
      'System32/WindowsPowerShell/v1.0/powershell.exe',
    ),
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      fileURLToPath(new URL('../native/windows-job-host/build.ps1', import.meta.url)),
    ],
    { shell: false, windowsHide: true, timeout: 30000, maxBuffer: 1048576 },
  );
  process.stderr.write(helper.stderr ?? '');
  if (helper.status !== 0) {
    process.stderr.write(helper.stdout ?? '');
    throw Error('Helper build failed');
  }
  manifest.helper = JSON.parse(helper.stdout.toString());
}
fs.writeFileSync(
  path.join(tools.root, 'config/build.json'),
  JSON.stringify(manifest, null, 2) + '\n',
);
console.log(JSON.stringify(manifest, null, 2));
