import fs from 'node:fs';
import path from 'node:path';
import { runtimePaths } from './runtime.js';
export function assertPrivateDatabaseFile(file: string) {
  const local = process.env.LOCALAPPDATA;
  if (!local) throw Error('Private runtime missing');
  const paths = runtimePaths(local),
    relative = path.relative(paths.root, path.resolve(file));
  if (
    !['state', 'tmp'].includes(relative.split(path.sep)[0] ?? '') ||
    relative.startsWith('..') ||
    path.isAbsolute(relative) ||
    !file.endsWith('.db') ||
    file.includes(':', 3)
  )
    throw Error('Private database path required');
  let ancestor = path.dirname(path.resolve(file));
  while (ancestor !== path.dirname(ancestor)) {
    if (fs.lstatSync(ancestor).isSymbolicLink()) throw Error('Linked database ancestor');
    ancestor = path.dirname(ancestor);
  }
  for (const name of [file, file + '-wal', file + '-shm'])
    if (fs.existsSync(name)) {
      const identity = fs.lstatSync(name);
      if (!identity.isFile() || identity.isSymbolicLink() || identity.nlink !== 1)
        throw Error('Linked or nonregular database denied');
    }
  return paths;
}
