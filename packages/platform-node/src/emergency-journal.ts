import fs from 'node:fs';
import path from 'node:path';
import { runtimePaths } from './runtime.js';
export class EmergencyJournal {
  private readonly file: number;
  constructor(destination: string, owner: string) {
    if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(owner)) throw Error('Invalid emergency owner');
    const local = process.env.LOCALAPPDATA;
    if (!local) throw Error('Private runtime required');
    const relative = path.relative(runtimePaths(local).root, path.resolve(destination));
    if (
      !relative ||
      relative.startsWith('..') ||
      path.isAbsolute(relative) ||
      !['state', 'tmp'].includes(relative.split(path.sep)[0] ?? '')
    )
      throw Error('Private emergency journal required');
    let ancestor = path.dirname(destination);
    while (ancestor !== path.dirname(ancestor)) {
      if (fs.lstatSync(ancestor).isSymbolicLink()) throw Error('Linked journal ancestor');
      ancestor = path.dirname(ancestor);
    }
    const ownership = destination + '.owner.json';
    if (fs.existsSync(destination)) {
      if (
        !fs.existsSync(ownership) ||
        fs.lstatSync(ownership).isSymbolicLink() ||
        fs.statSync(ownership).size > 4096
      )
        throw Error('Emergency ownership unknown');
      const record = JSON.parse(fs.readFileSync(ownership, 'utf8'));
      if (
        record.owner !== owner ||
        record.destination !== destination ||
        record.state !== 'protected'
      )
        throw Error('Emergency ownership mismatch');
      const identity = fs.lstatSync(destination);
      if (
        !identity.isFile() ||
        identity.isSymbolicLink() ||
        identity.nlink !== 1 ||
        identity.size !== 16 * 1024 ** 2
      )
        throw Error('Emergency journal identity mismatch');
      this.file = fs.openSync(destination, 'r+');
    } else {
      fs.writeFileSync(
        ownership,
        JSON.stringify({ owner, destination, state: 'creating', bytes: 16 * 1024 ** 2 }),
        { flag: 'wx', mode: 0o600 },
      );
      this.file = fs.openSync(destination, 'wx+', 0o600);
      try {
        const zeros = Buffer.alloc(65536);
        for (let offset = 0; offset < 16 * 1024 ** 2; offset += zeros.length)
          fs.writeSync(this.file, zeros, 0, zeros.length, offset);
        fs.fsyncSync(this.file);
        fs.writeFileSync(
          ownership,
          JSON.stringify({ owner, destination, state: 'protected', bytes: 16 * 1024 ** 2 }),
          { mode: 0o600 },
        );
      } catch (error) {
        fs.closeSync(this.file);
        throw error;
      }
    }
  }
  record(
    code: 'log-write-failure' | 'execution-write-failure' | 'bootstrap-failure',
    runId?: string,
  ): void {
    if (runId && !/^[a-zA-Z0-9._:-]{1,128}$/.test(runId)) throw Error('Invalid emergency owner');
    const data = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        code,
        runId: runId ?? null,
        at: new Date().toISOString(),
      }),
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(data.length);
    fs.writeSync(this.file, data, 0, data.length, 4);
    fs.writeSync(this.file, header, 0, 4, 0);
    fs.fsyncSync(this.file);
  }
  read(): unknown {
    const header = Buffer.alloc(4);
    fs.readSync(this.file, header, 0, 4, 0);
    const bytes = header.readUInt32LE();
    if (bytes === 0) return null;
    if (bytes > 4096) throw Error('Emergency record corrupt');
    const data = Buffer.alloc(bytes);
    fs.readSync(this.file, data, 0, bytes, 4);
    return JSON.parse(data.toString('utf8'));
  }
  close(): void {
    fs.closeSync(this.file);
  }
}
