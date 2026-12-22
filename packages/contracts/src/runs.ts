import { Type, type Static } from '@sinclair/typebox';
import { Identifier, SchemaVersion } from './primitives.js';
export const RunState = Type.Union(
  (
    [
      'queued',
      'running',
      'cancel-requested',
      'passed',
      'failed',
      'canceled',
      'interrupted',
      'blocked',
      'unknown',
    ] as const
  ).map((value) => Type.Literal(value)),
);
export const AttemptState = Type.Union(
  (['running', 'passed', 'failed', 'canceled', 'interrupted', 'unknown'] as const).map((value) =>
    Type.Literal(value),
  ),
);
export const CleanupState = Type.Union(
  (['pending', 'complete', 'needs-human-review', 'failed'] as const).map((value) =>
    Type.Literal(value),
  ),
);
export const Principal = Type.Object(
  {
    schemaVersion: SchemaVersion,
    id: Identifier,
    kind: Type.Union([Type.Literal('human'), Type.Literal('agent')]),
    scopes: Type.Array(Identifier, { maxItems: 32, uniqueItems: true }),
  },
  { additionalProperties: false },
);
export type RunState = Static<typeof RunState>;
export type AttemptState = Static<typeof AttemptState>;
export type CleanupState = Static<typeof CleanupState>;
export type Principal = Static<typeof Principal>;
