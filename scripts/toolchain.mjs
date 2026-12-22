import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { assertPolicy, approvedRoot, pnpmArguments, assertEffective } from './store-policy.mjs';
export async function resolveToolchain() {
  const workspace = fileURLToPath(new URL('../', import.meta.url));
  assertPolicy(workspace);
  const local = process.env.LOCALAPPDATA;
  if (!local || !path.isAbsolute(local) || local.includes('#!sandbox.'))
    throw Error('Canonical user LOCALAPPDATA required');
  const root = approvedRoot;
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'tools/manifest.json'), 'utf8'));
  const tools = [
    ['node', 'tools/node/22.24.0/node.exe', 'v22.24.0', manifest.nodeSha256],
    [
      'pnpm',
      'tools/pnpm/12.30.1/node_modules/@pnpm/exe.win32-x64/pnpm.exe',
      '12.30.1',
      manifest.pnpmSha256,
    ],
  ];
  const results = [];
  for (const [name, relative, expected, sha256] of tools) {
    const executable = path.join(root, relative);
    let current = executable;
    while (current !== path.dirname(current)) {
      if (fs.lstatSync(current).isSymbolicLink()) throw Error('Linked tool path denied');
      current = path.dirname(current);
    }
    if (!/^[A-Fa-f0-9]{64}$/.test(sha256)) throw Error('Invalid approved tool digest');
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(executable, { highWaterMark: 65536 }))
      hash.update(chunk);
    if (hash.digest('hex') !== sha256.toLowerCase()) throw Error('Tool integrity mismatch');
    const result = spawnSync(
      executable,
      name === 'pnpm' ? [...pnpmArguments(), '--version'] : ['--version'],
      { cwd: root, shell: false, windowsHide: true, timeout: 5000, maxBuffer: 4096 },
    );
    const version = result.stdout?.toString().trim();
    if (result.status !== 0 || version !== expected) throw Error('Runtime version mismatch');
    results.push({ name, executable, version, sha256 });
  }
  const acl = spawnSync(
    path.join(
      process.env.SystemRoot ?? 'C:/Windows',
      'System32/WindowsPowerShell/v1.0/powershell.exe',
    ),
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      fileURLToPath(new URL('./check-acl.ps1', import.meta.url)),
    ],
    { shell: false, windowsHide: true, timeout: 10000, maxBuffer: 16384 },
  );
  if (acl.status !== 0) throw Error('Private ACL verification failed: ' + acl.stderr?.toString());
  const effective = spawnSync(
    results[1].executable,
    [...pnpmArguments(), 'config', 'list', '--json'],
    { cwd: workspace, shell: false, windowsHide: true, timeout: 10000, maxBuffer: 65536 },
  );
  if (effective.status !== 0) throw Error('Cannot verify effective pnpm configuration');
  assertEffective(JSON.parse(effective.stdout.toString()));
  return {
    root,
    tools: results,
    pnpmArgs: pnpmArguments(),
    acl: JSON.parse(acl.stdout.toString()),
  };
}
