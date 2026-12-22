import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveToolchain } from './toolchain.mjs';
import { privateBuild } from './workspace.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const tools = await resolveToolchain();
const build = privateBuild(root, tools.root);
const { readMigration } = await import(
  pathToFileURL(path.join(build.buildRoot, 'packages/platform-node/dist/index.js'))
);
readMigration(path.join(root, 'migrations'));
console.log('Migration manifest checksums verified (M01, M02)');
