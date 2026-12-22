import { Type, FormatRegistry, type Static } from '@sinclair/typebox';
import { Identifier, SchemaVersion } from './primitives.js';
import { CleanupState } from './runs.js';
FormatRegistry.Set('studio-utc', (value) => {
  try {
    return new Date(value).toISOString() === value;
  } catch {
    return false;
  }
});
const Timestamp = Type.String({
  format: 'studio-utc',
  minLength: 24,
  maxLength: 24,
  pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$',
});
const common = {
  schemaVersion: SchemaVersion,
  runId: Identifier,
  sequence: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  at: Timestamp,
};
const terminal = Type.Union(
  (['passed', 'failed', 'canceled', 'interrupted', 'blocked', 'unknown'] as const).map((v) =>
    Type.Literal(v),
  ),
);
export const RunEvent = Type.Union([
  Type.Object(
    {
      ...common,
      type: Type.Literal('attempt.output'),
      attemptId: Identifier,
      payload: Type.Object(
        {
          channel: Type.Union([Type.Literal('out'), Type.Literal('err')]),
          text: Type.String({ maxLength: 8192 }),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      type: Type.Literal('run.queued'),
      payload: Type.Object({ planId: Identifier }, { additionalProperties: false }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      type: Type.Literal('run.started'),
      payload: Type.Object({ startedAt: Timestamp }, { additionalProperties: false }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      type: Type.Literal('run.cancelRequested'),
      payload: Type.Object(
        { reason: Type.String({ minLength: 1, maxLength: 2048 }) },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      type: Type.Literal('attempt.started'),
      attemptId: Identifier,
      payload: Type.Object(
        { checkId: Identifier, ordinal: Type.Integer({ minimum: 1, maximum: 1000000 }) },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      type: Type.Literal('attempt.finished'),
      attemptId: Identifier,
      payload: Type.Object(
        {
          status: Type.Union(
            (['passed', 'failed', 'canceled', 'interrupted', 'unknown'] as const).map((v) =>
              Type.Literal(v),
            ),
          ),
          outcomeKind: Identifier,
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      type: Type.Literal('run.finished'),
      payload: Type.Object(
        { status: terminal, acceptance: Type.Boolean(), cleanupStatus: CleanupState },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
]);
export type RunEvent = Static<typeof RunEvent>;
