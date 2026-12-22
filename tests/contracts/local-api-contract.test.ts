import { describe, expect, it } from 'vitest';
import { ErrorCode, RunSnapshot, parse } from '../../packages/contracts/src/index.js';

describe('local API contracts', () => {
  it('ErrorCode includes every status-mapped API error', () => {
    const codes = [
      'INVALID_INPUT',
      'AUTH_REQUIRED',
      'CSRF_REQUIRED',
      'FORBIDDEN',
      'ORIGIN_REJECTED',
      'NOT_FOUND',
      'PLAN_STALE',
      'CONFLICT',
      'IDEMPOTENCY_CONFLICT',
      'SNAPSHOT_REQUIRED',
      'LIMIT_EXCEEDED',
      'QUEUE_FULL',
      'RATE_LIMITED',
      'SSE_LIMIT',
      'RESOURCE_UNAVAILABLE',
      'INTERNAL_ERROR',
    ] as const;
    for (const code of codes) {
      expect(() => parse(ErrorCode, code)).not.toThrow();
    }
    expect(() => parse(ErrorCode, 'NOT_A_REAL_CODE')).toThrow();
  });

  it('RunSnapshot.cleanupStatus matches CleanupState', () => {
    expect(
      parse(RunSnapshot, {
        id: '01234567-89ab-7cde-f012-3456789abcde',
        status: 'queued',
        cleanupStatus: 'pending',
        lastSequence: 0,
        result: {},
      }).cleanupStatus,
    ).toBe('pending');
    expect(() =>
      parse(RunSnapshot, {
        id: '01234567-89ab-7cde-f012-3456789abcde',
        status: 'queued',
        cleanupStatus: 'unexpected',
        lastSequence: 0,
        result: {},
      }),
    ).toThrow();
  });
});
