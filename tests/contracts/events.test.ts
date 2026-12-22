import { it, expect } from 'vitest';
import { parse, RunEvent, StudioError } from '../../packages/contracts/src/index.js';
it('strict versioned envelopes reject unknown input, invalid dates and missing ownership', () => {
  const event = {
    schemaVersion: 1,
    runId: 'run-1',
    sequence: 1,
    at: '2026-12-21T00:00:00.000Z',
    type: 'run.queued',
    payload: { planId: 'plan-1' },
  };
  expect(parse(RunEvent, event)).toEqual(event);
  for (const invalid of [
    { ...event, schemaVersion: 2 },
    { ...event, sequence: 0 },
    { ...event, at: '2026-99-99T00:00:00.000Z' },
    { ...event, payload: { planId: 'p', extra: true } },
    { ...event, type: 'attempt.started', payload: { checkId: 'check', ordinal: 1 } },
  ])
    expect(() => parse(RunEvent, invalid)).toThrow();
  expect(() =>
    parse(StudioError, {
      schemaVersion: 1,
      error: { code: 'SHELL', message: 'bad', requestId: 'r' },
    }),
  ).toThrow();
});
