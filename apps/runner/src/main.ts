import { fileURLToPath } from 'node:url';
if (process.version !== 'v22.24.0') throw Error('RUNTIME_MISMATCH');
if (process.argv.length !== 3 || !['doctor', 'serve'].includes(process.argv[2]!))
  throw Error('Unsupported command');
const local = process.env.LOCALAPPDATA;
if (!local) throw Error('LOCALAPPDATA missing');
if (process.argv[2] === 'doctor') {
  const { diagnose } = await import('./composition.js');
  const result = diagnose(local, fileURLToPath(new URL('../../../migrations/', import.meta.url)));
  console.log(JSON.stringify(result, null, 2));
  if (!result.disk.sufficient) process.exitCode = 1;
} else {
  const { serve } = await import('./serve.js');
  await serve();
}
