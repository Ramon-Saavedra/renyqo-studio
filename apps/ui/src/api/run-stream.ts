import type { RunEvent as Transition, RunSnapshot } from '@studio/contracts';
export type RunStreamCallbacks = {
  getRun: () => RunSnapshot | null;
  setRun: (run: RunSnapshot) => void;
  appendOutput: (text: string) => void;
  setStreamState: (state: string) => void;
  setError: (message: string) => void;
  clearError: () => void;
  isAuthenticated: () => boolean;
  onUnauthorized: () => void;
  terminal: ReadonlySet<string>;
  loadSnapshot: (id: string) => Promise<void>;
  refreshRun: (id: string) => Promise<RunSnapshot>;
};

/** SSE over fetch streaming; cursor uses query `after=` (server also accepts Last-Event-ID). */
export async function connectRunStream(
  runId: string,
  signal: AbortSignal,
  callbacks: RunStreamCallbacks,
): Promise<void> {
  let delay = 250;
  while (!signal.aborted) {
    try {
      callbacks.setStreamState('Connecting');
      const after = callbacks.getRun()?.lastSequence ?? 0;
      const response = await fetch('/api/v1/runs/' + runId + '/events?after=' + after, {
        credentials: 'same-origin',
        signal,
      });
      if (response.status === 401) {
        callbacks.onUnauthorized();
        throw Error('AUTH_REQUIRED');
      }
      if (response.status === 409) {
        await callbacks.loadSnapshot(runId);
        const current = callbacks.getRun();
        if (current && callbacks.terminal.has(current.status)) {
          callbacks.setStreamState('Persisted result');
          return;
        }
        continue;
      }
      if (!response.ok || !response.body) throw Error('STREAM_UNAVAILABLE');
      callbacks.setStreamState('Connected');
      callbacks.clearError();
      delay = 250;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          if (buffer.length > 1024 * 1024) throw Error('STREAM_LIMIT');
          let boundary: number;
          while ((boundary = buffer.indexOf('\n\n')) >= 0) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            if (frame.startsWith(':')) continue;
            if (frame.includes('event: snapshot-required')) {
              await callbacks.loadSnapshot(runId);
              throw Error('SNAPSHOT_REQUIRED');
            }
            const data = frame.split('\n').find((line) => line.startsWith('data: '));
            if (!data) continue;
            const event = JSON.parse(data.slice(6)) as Transition;
            const run = callbacks.getRun();
            if (!run || event.sequence <= run.lastSequence) continue;
            if (event.sequence !== run.lastSequence + 1) {
              await callbacks.loadSnapshot(runId);
              throw Error('SNAPSHOT_REQUIRED');
            }
            if (event.type === 'attempt.output') {
              callbacks.appendOutput(event.payload.text);
              callbacks.setRun({ ...run, lastSequence: event.sequence });
            } else {
              const current = await callbacks.refreshRun(runId);
              callbacks.setRun(current);
              if (callbacks.terminal.has(current.status)) {
                await callbacks.loadSnapshot(runId);
                callbacks.setStreamState('Persisted result');
                return;
              }
            }
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      const run = callbacks.getRun();
      if (run && callbacks.terminal.has(run.status)) {
        callbacks.setStreamState('Persisted result');
        return;
      }
    } catch (caught) {
      if (signal.aborted) return;
      callbacks.setError(caught instanceof Error ? caught.message : 'STREAM_UNAVAILABLE');
      if (!callbacks.isAuthenticated()) return;
    }
    callbacks.setStreamState('Reconnecting');
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, delay);
      signal.addEventListener('abort', done, { once: true });
    });
    delay = Math.min(delay * 2, 5000);
  }
}
