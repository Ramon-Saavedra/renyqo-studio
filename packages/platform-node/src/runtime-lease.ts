import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const sha = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export async function acquireRuntimeLease(
  helperManifest: string,
  directory: string,
): Promise<() => Promise<void>> {
  const directoryIdentity = fs.lstatSync(directory);
  if (!directoryIdentity.isDirectory() || directoryIdentity.isSymbolicLink())
    throw Error('Private lease directory required');
  const manifest = JSON.parse(fs.readFileSync(helperManifest, 'utf8')) as {
    artifact: string;
    artifactSha256: string;
    protocolVersion: number;
  };
  if (
    manifest.protocolVersion !== 2 ||
    sha(manifest.artifact).toUpperCase() !== manifest.artifactSha256
  )
    throw Error('Helper provenance mismatch');
  const child = spawn(manifest.artifact, ['--lease', path.join(directory, 'runtime.lease')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
  });
  const closed = once(child, 'close');
  try {
    await new Promise<void>((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(Error('Lease readiness timeout')), 5000);
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        if (output.length > 1024) {
          clearTimeout(timer);
          reject(Error('Lease protocol limit'));
        } else if (output.includes('lease:ready')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr.resume();
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', () => {
        clearTimeout(timer);
        reject(Error('INSTANCE_BUSY'));
      });
    });
  } catch (error) {
    child.stdin.end();
    await closed;
    throw error;
  }
  return async () => {
    child.stdin.end();
    await closed;
  };
}
