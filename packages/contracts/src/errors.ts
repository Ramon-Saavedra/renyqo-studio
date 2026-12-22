import { Type, type Static } from '@sinclair/typebox';
import { Identifier, SchemaVersion } from './primitives.js';
export const ErrorCode = Type.Union(
  (
    [
      'INVALID_INPUT',
      'AUTH_REQUIRED',
      'FORBIDDEN',
      'ORIGIN_REJECTED',
      'NOT_FOUND',
      'PLAN_STALE',
      'CONFLICT',
      'IDEMPOTENCY_CONFLICT',
      'ARTIFACT_EXPIRED',
      'LIMIT_EXCEEDED',
      'QUEUE_FULL',
      'CSRF_REQUIRED',
      'RATE_LIMITED',
      'SSE_LIMIT',
      'RESOURCE_UNAVAILABLE',
      'SNAPSHOT_REQUIRED',
      'RUNTIME_MISSING',
      'RUNTIME_MISMATCH',
      'INTERNAL_ERROR',
    ] as const
  ).map((value) => Type.Literal(value)),
);
export const StudioError = Type.Object(
  {
    schemaVersion: SchemaVersion,
    error: Type.Object(
      {
        code: ErrorCode,
        message: Type.String({ minLength: 1, maxLength: 2048 }),
        requestId: Identifier,
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
export type StudioError = Static<typeof StudioError>;
