import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** Every executable and target in this fixture is a private copy; no Backend checkout is used. */
export async function backendFixture() {
  const privateRoot = path.join(process.env.LOCALAPPDATA, 'RenyqoStudio');
  const build = JSON.parse(fs.readFileSync(path.join(privateRoot, 'config/build.json'), 'utf8'));
  const platform = await import(
    pathToFileURL(path.join(build.buildRoot, 'packages/platform-node/dist/index.js')).href
  );
  const { fileDigest } = await import(
    pathToFileURL(path.join(build.buildRoot, 'packages/platform-node/dist/backend-repository.js'))
      .href
  );
  const directory = fs.mkdtempSync(path.join(privateRoot, 'tmp/be-format-repository-'));
  const state = fs.mkdtempSync(path.join(privateRoot, 'tmp/be-format-state-'));
  fs.mkdirSync(path.join(directory, 'src'));
  fs.mkdirSync(path.join(directory, '.git'));
  fs.writeFileSync(path.join(directory, '.git/config'), '[core]\n bare = false\n');
  fs.writeFileSync(path.join(directory, '.git/HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(directory, 'src/main.ts'), 'export const answer = 42;\n');
  fs.writeFileSync(
    path.join(directory, '.prettierrc'),
    '{"singleQuote":true,"trailingComma":"all","endOfLine":"lf"}\n',
  );
  fs.writeFileSync(
    path.join(directory, 'package.json'),
    '{"name":"backend-fixture","private":true,"engines":{"node":">=22.24.0 <23"}}\n',
  );
  fs.writeFileSync(path.join(directory, '.nvmrc'), '22.24.0\n');
  fs.writeFileSync(
    path.join(directory, 'package-lock.json'),
    JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/prettier': { version: '3.10.3' } },
    }),
  );
  const approvedFormatter = fs.realpathSync(path.resolve('node_modules/prettier'));
  fs.mkdirSync(path.join(directory, 'node_modules'));
  fs.cpSync(approvedFormatter, path.join(directory, 'node_modules/prettier'), {
    recursive: true,
    filter: (source) =>
      path.relative(approvedFormatter, source).split(path.sep)[0] !== 'node_modules',
  });
  const remote = 'https://github.com/Ramon-Saavedra/renyqo-app';
  const identity = { remote, branch: 'main', commit: '1'.repeat(40) };
  const inspectGit = (...args) => {
    if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return directory;
    if (args[0] === 'rev-parse') return identity.commit;
    if (args[0] === 'symbolic-ref') return identity.branch;
    if (args[0] === 'remote') return args.length === 1 ? 'origin' : identity.remote;
    if (args[0] === 'status') return '';
    throw Error('Unsupported fixture Git query');
  };
  const helperManifest = path.join(path.dirname(build.helper.artifact), 'manifest.json');
  const installationId = 'backend-test-' + randomUUID();
  const repository = new platform.BackendRepository(
    directory,
    remote,
    process.execPath,
    installationId,
    build.helper.artifactSha256.toLowerCase(),
    fileDigest(process.execPath),
    approvedFormatter,
    inspectGit,
  );
  return {
    directory,
    state,
    repository,
    helperManifest,
    build,
    platform,
    identity,
    async open(options = {}) {
      return platform.FixtureRuntime.open({
        directory: state,
        node: process.execPath,
        helperManifest,
        fixture: path.join(build.buildRoot, 'packages/platform-node/src/execution-fixture.cjs'),
        installationId,
        migrations: path.join(build.buildRoot, 'migrations'),
        backend: repository,
        metrics: () => ({
          availableMemory: 16 * 1024 ** 3,
          cpuBusy: 0,
          freeDisk: 100 * 1024 ** 3,
          diskCapacity: 500 * 1024 ** 3,
        }),
        ...options,
      });
    },
  };
}
