import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveToolchain } from './toolchain.mjs';
import { verifyFrozenLock } from './workspace.mjs';
import { runQuality } from './quality-gates.mjs';

if (process.argv.length !== 2) throw Error('Quality check accepts no arguments');
const root = fileURLToPath(new URL('../', import.meta.url));
const toolchain = await resolveToolchain();
verifyFrozenLock(root, path.join(toolchain.root, 'config/workspace.json'));
runQuality(root, toolchain.tools[0].executable, {
  ...process.env,
  STUDIO_PNPM: toolchain.tools[1].executable,
  PATH: path.dirname(toolchain.tools[0].executable) + ';' + process.env.PATH,
});
