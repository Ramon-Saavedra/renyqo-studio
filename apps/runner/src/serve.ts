import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FixtureRuntime, runtimePaths, BackendRepository } from '@studio/platform-node';
import { startLocalApi } from './api/start-local-api.js';

export async function serve() {
  const started = performance.now();
  const initialMemory = process.memoryUsage();
  const local = process.env.LOCALAPPDATA;
  if (!local) throw Error('Private runtime missing');
  const paths = runtimePaths(local),
    root = fileURLToPath(new URL('../../../', import.meta.url));
  const build = JSON.parse(fs.readFileSync(path.join(paths.root, 'config/build.json'), 'utf8')) as {
    buildRoot: string;
    helper?: { artifact: string; artifactSha256: string };
  };
  if (path.resolve(build.buildRoot) !== path.resolve(root) || !build.helper)
    throw Error('Complete private build required');
  const installation = JSON.parse(
    fs.readFileSync(path.join(paths.root, 'config/installation.json'), 'utf8'),
  ) as { installationId: string };
  if (!fs.existsSync(paths.state)) fs.mkdirSync(paths.state);
  const stateIdentity = fs.lstatSync(paths.state);
  if (!stateIdentity.isDirectory() || stateIdentity.isSymbolicLink())
    throw Error('Private state directory required');
  const workspace = JSON.parse(
    fs.readFileSync(path.join(paths.root, 'config/workspace.json'), 'utf8'),
  ) as { workspaceRoot: string };
  const backend = BackendRepository.forInstallation(
    paths.root,
    workspace.workspaceRoot,
    process.execPath,
    installation.installationId,
    build.helper.artifactSha256.toLowerCase(),
  );
  const runtime = await FixtureRuntime.open({
    backend,
    directory: paths.state,
    node: process.execPath,
    helperManifest: path.join(path.dirname(build.helper.artifact), 'manifest.json'),
    fixture: path.join(root, 'packages/platform-node/src/execution-fixture.cjs'),
    installationId: installation.installationId,
    migrations: path.join(root, 'migrations'),
  });
  let api: Awaited<ReturnType<typeof startLocalApi>>;
  try {
    api = await startLocalApi(runtime, { uiDirectory: path.join(root, 'apps/ui/dist') });
  } catch (error) {
    await runtime.close();
    throw error;
  }
  const discovery = path.join(paths.root, 'config/discovery.json');
  try {
    if (fs.existsSync(discovery)) {
      const stat = fs.lstatSync(discovery);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 4096)
        throw Error('Discovery ownership unknown');
      const prior = JSON.parse(fs.readFileSync(discovery, 'utf8')) as { installationId?: string };
      if (prior.installationId !== installation.installationId)
        throw Error('Discovery ownership unknown');
    }
    fs.writeFileSync(
      discovery,
      JSON.stringify({
        schemaVersion: 1,
        installationId: installation.installationId,
        origin: api.origin,
        epoch: runtime.store.epoch,
      }),
      { mode: 0o600 },
    );
  } catch (error) {
    await api.close();
    throw error;
  }
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    try {
      await api.close();
    } catch {
      process.exitCode = 1;
    } finally {
      try {
        const current = JSON.parse(fs.readFileSync(discovery, 'utf8')) as { epoch: string };
        if (current.epoch === runtime.store.epoch) fs.unlinkSync(discovery);
      } catch {
        process.exitCode = 1;
      }
      process.stdin.pause();
      if (process.connected) {
        process.send?.({
          type: 'studio-stopped',
          measurements: {
            elapsedMs: performance.now() - started,
            initialMemory,
            finalMemory: process.memoryUsage(),
            cpuMicroseconds: process.cpuUsage(),
            resourceUsage: process.resourceUsage(),
          },
        });
        process.disconnect();
      }
    }
  };
  process.once('SIGINT', () => {
    void close();
  });
  process.once('SIGTERM', () => {
    void close();
  });
  process.once('disconnect', () => {
    void close();
  });
  process.stdin.resume();
  process.stdin.once('end', () => {
    void close();
  });
  if (process.send)
    process.send({ type: 'studio-ready', origin: api.origin, bootstrapToken: api.bootstrapToken });
  else
    console.log(
      'Private launch (single use, 60 seconds): ' +
        api.origin +
        '/#bootstrap=' +
        api.bootstrapToken,
    );
  return { close };
}
