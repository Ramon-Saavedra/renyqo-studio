import fs from 'node:fs';
import path from 'node:path';
export const approvedRoot = 'C:/Users/GBT H510M_NVDA/AppData/Local/RenyqoStudio';
export const approvedNode = path.join(approvedRoot, 'tools/node/22.24.0/node.exe');
export const approvedPnpm = path.join(
  approvedRoot,
  'tools/pnpm/12.30.1/node_modules/@pnpm/exe.win32-x64/pnpm.exe',
);
export const policy = {
  packages: ['apps/*', 'packages/*'],
  storeDir: 'C:/Users/GBT H510M_NVDA/AppData/Local/RenyqoStudio/pnpm-store',
  pmOnFail: 'error',
  runtimeOnFail: 'error',
  runtime: false,
  verifyDepsBeforeRun: 'error',
  ignoreScripts: true,
  ignorePnpmfile: true,
  strictPeerDependencies: true,
  engineStrict: true,
  saveExact: true,
  enableGlobalVirtualStore: false,
};
const normalized = (value) => path.resolve(value).toLowerCase();
export function assertEnvironment(env) {
  for (const name of Object.keys(env))
    if (
      /^(npm_|pnpm_|corepack_)/i.test(name) ||
      /^(NODE_OPTIONS|NODE_PATH)$/i.test(name) ||
      (/^STUDIO_/i.test(name) && name.toUpperCase() !== 'STUDIO_PNPM')
    )
      throw Error('Unsupported toolchain environment override: ' + name);
  if (env.STUDIO_PNPM && normalized(env.STUDIO_PNPM) !== normalized(approvedPnpm))
    throw Error('Private package manager mismatch');
  if (
    !env.LOCALAPPDATA ||
    normalized(path.join(env.LOCALAPPDATA, 'RenyqoStudio')) !== normalized(approvedRoot)
  )
    throw Error('Private runtime root mismatch');
}
export function assertPolicy(
  root,
  env = process.env,
  runtime = { executable: process.execPath, version: process.version },
) {
  assertEnvironment(env);
  if (normalized(runtime.executable) !== normalized(approvedNode) || runtime.version !== 'v22.24.0')
    throw Error('Private Node runtime mismatch');
  const config = JSON.parse(fs.readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8'));
  if (JSON.stringify(Object.keys(config).sort()) !== JSON.stringify(Object.keys(policy).sort()))
    throw Error('Missing or unexpected workspace policy');
  for (const [key, value] of Object.entries(policy))
    if (JSON.stringify(config[key]) !== JSON.stringify(value))
      throw Error('Unsafe workspace policy: ' + key);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (
    pkg.packageManager !== 'pnpm@12.30.1' ||
    pkg.engines?.node !== '22.24.0' ||
    pkg.devEngines ||
    pkg.pnpm
  )
    throw Error('Unexpected package manager/runtime declaration');
  return config;
}
export function pnpmArguments() {
  return [
    '--config.minimumReleaseAgeStrict=true',
    '--pm-on-fail=error',
    '--runtime-on-fail=error',
    '--config.runtime=false',
    '--config.verifyDepsBeforeRun=error',
    '--config.ignorePnpmfile=true',
    '--store-dir',
    path.join(approvedRoot, 'pnpm-store'),
    '--state-dir',
    path.join(approvedRoot, 'tools/pnpm-state'),
    '--config.configDir=' + path.join(approvedRoot, 'config/pnpm'),
    '--config.pnpmHomeDir=' + path.join(approvedRoot, 'tools/pnpm'),
  ];
}
export function assertEffective(config) {
  for (const [key, value] of Object.entries(policy)) {
    if (
      JSON.stringify(config[key]) !== JSON.stringify(value) &&
      !(
        key === 'storeDir' &&
        typeof config[key] === 'string' &&
        normalized(config[key]) === normalized(value)
      )
    )
      throw Error('Effective pnpm policy mismatch: ' + key);
  }
}
