import { Type, type Static } from '@sinclair/typebox';
import { CleanupState, RunState } from './runs.js';
import { Identifier } from './primitives.js';
export const BootstrapRequest = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    bootstrapToken: Type.String({ minLength: 43, maxLength: 43, pattern: '^[A-Za-z0-9_-]+$' }),
  },
  { additionalProperties: false },
);
export const EmptyRequest = Type.Object(
  { schemaVersion: Type.Literal(1) },
  { additionalProperties: false },
);
export const CancelRequest = Type.Object(
  { schemaVersion: Type.Literal(1), reason: Type.Literal('human cancellation') },
  { additionalProperties: false },
);
export const RunParams = Type.Object({ id: Identifier }, { additionalProperties: false });
export const EventQuery = Type.Object(
  { after: Type.Optional(Type.String({ pattern: '^[0-9]{1,16}$', maxLength: 16 })) },
  { additionalProperties: false },
);
export type BootstrapRequest = Static<typeof BootstrapRequest>;

export const RunSnapshot = Type.Object(
  {
    id: Identifier,
    status: RunState,
    cleanupStatus: CleanupState,
    lastSequence: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    result: Type.Unknown(),
  },
  { additionalProperties: false },
);
export type RunSnapshot = Static<typeof RunSnapshot>;
