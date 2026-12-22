import fs from 'node:fs';
import path from 'node:path';
/** Fixed names and an aggregate pool of eight 8 MiB segments per attempt. */
export class BoundedLogs {
  readonly names: string[] = [];
  private readonly channels = new Map<
    'out' | 'err',
    { handle: number; bytes: number; ordinal: number }
  >();
  private closed = false;
  constructor(
    private readonly directory: string,
    private readonly writer: (handle: number, text: Buffer) => void = (handle, text) => {
      if (fs.writeSync(handle, text) !== text.length) throw Error('Incomplete log write');
    },
  ) {
    try {
      for (const channel of ['out', 'err'] as const) this.open(channel, 0);
    } catch (error) {
      this.close();
      throw error;
    }
  }
  private open(channel: 'out' | 'err', ordinal: number) {
    if (this.names.length >= 8) throw Error('LOG_LIMIT');
    const name =
      (channel === 'out' ? 'stdout' : 'stderr') + (ordinal ? '-' + ordinal : '') + '.log';
    const handle = fs.openSync(path.join(this.directory, name), 'wx', 0o600);
    this.names.push(name);
    this.channels.set(channel, { handle, bytes: 0, ordinal });
  }
  write(channel: 'out' | 'err', text: string): void {
    if (this.closed) throw Error('LOG_CLOSED');
    const data = Buffer.from(text);
    let offset = 0;
    while (offset < data.length) {
      let current = this.channels.get(channel)!;
      if (current.bytes === 8 * 1024 ** 2) {
        fs.fsyncSync(current.handle);
        fs.closeSync(current.handle);
        this.channels.delete(channel);
        this.open(channel, current.ordinal + 1);
        current = this.channels.get(channel)!;
      }
      const length = Math.min(data.length - offset, 8 * 1024 ** 2 - current.bytes),
        part = data.subarray(offset, offset + length);
      this.writer(current.handle, part);
      current.bytes += length;
      offset += length;
    }
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    let failure: unknown;
    for (const value of this.channels.values()) {
      try {
        fs.fsyncSync(value.handle);
      } catch (error) {
        failure = error;
      } finally {
        fs.closeSync(value.handle);
      }
    }
    this.channels.clear();
    if (failure) throw failure;
  }
}
