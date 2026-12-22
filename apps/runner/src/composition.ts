import fs from 'node:fs';
import path from 'node:path';
import { runtimePaths, readMigration } from '@studio/platform-node';
export function diagnose(localAppData: string, migrationsRoot: string) {
  const paths = runtimePaths(localAppData);
  const installation: unknown = JSON.parse(
    fs.readFileSync(path.join(paths.root, 'config/installation.json'), 'utf8'),
  );
  if (
    !installation ||
    typeof installation !== 'object' ||
    !('policyVersion' in installation) ||
    installation.policyVersion !== 1
  )
    throw Error('Installation policy mismatch');
  const { entry } = readMigration(migrationsRoot);
  const disk = fs.statfsSync(paths.root);
  const free = Number(disk.bavail) * Number(disk.bsize),
    capacity = Number(disk.blocks) * Number(disk.bsize);
  const admissionReserve = Math.max(20 * 1024 ** 3, capacity * 0.1);
  return {
    schemaVersion: 1,
    installation,
    paths,
    migration: { version: entry.version, sha256: entry.sha256 },
    disk: { free, capacity, admissionReserve, sufficient: free >= admissionReserve },
    processMemory: process.memoryUsage(),
    supportedCommands: ['doctor', 'serve'],
  };
}
