import type { RunEvent } from '@studio/contracts';
import type { ExecutionStore, RunSnapshot } from './execution-store.js';
interface Client {
  runId: string;
  queue: RunEvent[];
  bytes: number;
  pending: ((value: IteratorResult<RunEvent>) => void) | undefined;
  error: Error | undefined;
  closed: boolean;
}
/** Synchronous snapshot/replay registration; transport consumption starts only after handoff completes. */
export class DurableEvents {
  private readonly clients = new Set<Client>();
  constructor(private readonly store: ExecutionStore) {}
  get count(): number {
    return this.clients.size;
  }
  publish(event: RunEvent): void {
    for (const client of this.clients)
      if (client.runId === event.runId) this.enqueue(client, event);
  }
  private enqueue(client: Client, event: RunEvent): void {
    const bytes = Buffer.byteLength(JSON.stringify(event));
    if (client.bytes + bytes > 1024 * 1024) {
      client.error = Error('SNAPSHOT_REQUIRED');
      this.close(client);
      return;
    }
    if (client.pending) {
      const resolve = client.pending;
      client.pending = undefined;
      resolve({ done: false, value: event });
    } else {
      client.queue.push(event);
      client.bytes += bytes;
    }
  }
  private close(client: Client): void {
    client.closed = true;
    client.queue = [];
    client.bytes = 0;
    this.clients.delete(client);
    if (client.pending) {
      const resolve = client.pending;
      client.pending = undefined;
      resolve({ done: true, value: undefined });
    }
  }
  subscribe(
    runId: string,
    after: number,
  ): { snapshot: RunSnapshot; events: AsyncIterableIterator<RunEvent>; close: () => void } {
    if (this.clients.size >= 5) throw Error('SSE_LIMIT');
    const snapshot = this.store.snapshot(runId);
    if (
      !Number.isSafeInteger(after) ||
      after < 0 ||
      after > snapshot.lastSequence ||
      snapshot.lastSequence - after > 1000
    )
      throw Error('SNAPSHOT_REQUIRED');
    const replay = this.store.events(runId, after);
    if (replay.some((event, index) => event.sequence !== after + index + 1))
      throw Error('SNAPSHOT_REQUIRED');
    const client: Client = {
      runId,
      queue: [],
      bytes: 0,
      pending: undefined,
      error: undefined,
      closed: false,
    };
    for (const event of replay) this.enqueue(client, event);
    if (client.error) throw client.error;
    this.clients.add(client);
    const events: AsyncIterableIterator<RunEvent> = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next: () => {
        if (client.error) return Promise.reject(client.error);
        const event = client.queue.shift();
        if (event) {
          client.bytes -= Buffer.byteLength(JSON.stringify(event));
          return Promise.resolve({ done: false as const, value: event });
        }
        if (client.closed) return Promise.resolve({ done: true as const, value: undefined });
        if (client.pending) return Promise.reject(Error('Concurrent stream read'));
        return new Promise((resolve) => {
          client.pending = resolve;
        });
      },
      return: () => {
        this.close(client);
        return Promise.resolve({ done: true, value: undefined });
      },
    };
    return { snapshot, events, close: () => this.close(client) };
  }
  closeAll(): void {
    for (const client of this.clients) this.close(client);
  }
}
