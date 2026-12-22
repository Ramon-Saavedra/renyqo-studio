import { StringDecoder } from 'node:string_decoder';
/** Holds an incomplete line until it can be redacted. Oversized lines are discarded, never partly persisted. */
export class RedactedOutput {
  private readonly decoder = new StringDecoder('utf8');
  private pending = '';
  private bytes = 0;
  incomplete = false;
  constructor(
    private readonly write: (text: string) => void,
    readonly limit = 64 * 1024 * 1024,
    private readonly quota?: { remaining: number },
  ) {}
  push(chunk: Buffer): void {
    if (this.incomplete) return;
    this.pending += this.decoder.write(chunk);
    while (this.pending.includes('\n')) {
      const end = this.pending.indexOf('\n');
      this.line(this.pending.slice(0, end + 1));
      this.pending = this.pending.slice(end + 1);
    }
    if (Buffer.byteLength(this.pending) > 8192) {
      this.pending = '';
      this.incomplete = true;
      this.write('[output truncated: oversized line]\n');
    }
  }
  private line(value: string): void {
    const safe = value
      .replace(/authorization\s*:[^\r\n]*/gi, 'Authorization: [REDACTED]')
      .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[REDACTED]@')
      .replace(/fixture-secret-[A-Za-z0-9]+/g, '[REDACTED]')
      .replace(/((?:password|token|secret)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]');
    const bytes = Buffer.byteLength(safe);
    if (this.bytes + bytes > this.limit || (this.quota && bytes > this.quota.remaining)) {
      this.incomplete = true;
      this.write('[output truncated: quota reached]\n');
      return;
    }
    this.bytes += bytes;
    if (this.quota) this.quota.remaining -= bytes;
    this.write(safe);
  }
  finish(): void {
    const tail = this.decoder.end();
    if (!this.incomplete && this.pending + tail) this.line(this.pending + tail);
    this.pending = '';
  }
}
export class HelperFrames {
  private readonly decoder = new StringDecoder('utf8');
  private pending = '';
  constructor(private readonly line: (line: string) => void) {}
  push(chunk: Buffer): void {
    this.pending += this.decoder.write(chunk);
    while (this.pending.includes('\n')) {
      const end = this.pending.indexOf('\n');
      if (end > 8192) throw Error('Helper frame limit');
      this.line(this.pending.slice(0, end).replace(/\r$/, ''));
      this.pending = this.pending.slice(end + 1);
    }
    if (this.pending.length > 8192) throw Error('Helper frame limit');
  }
  finish(): void {
    if (this.pending + this.decoder.end()) throw Error('Incomplete helper protocol');
  }
}
