import { Type, type Static } from '@sinclair/typebox';
import { Identifier, Digest } from './primitives.js';
export const FixtureMode = Type.Union(
  (['success', 'failure', 'hold', 'ignore', 'flood', 'secret', 'no-evidence'] as const).map(
    (value) => Type.Literal(value),
  ),
);
export type FixtureMode = Static<typeof FixtureMode>;
export const FixturePlanRequest = Type.Object(
  { schemaVersion: Type.Literal(1), scenario: FixtureMode },
  { additionalProperties: false },
);
export const FixtureApprovalRequest = Type.Object(
  { schemaVersion: Type.Literal(1), planId: Identifier, planDigest: Digest },
  { additionalProperties: false },
);
export const FixtureRunRequest = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    planId: Identifier,
    planDigest: Digest,
    approvalId: Identifier,
  },
  { additionalProperties: false },
);
export const FixtureContext = Type.Object(
  { installationId: Identifier, helperSha256: Digest, fixtureSha256: Digest },
  { additionalProperties: false },
);
export type FixtureContext = Static<typeof FixtureContext>;
export const FixturePlan = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    checkId: Type.Literal('studio.fixture'),
    stepKey: Type.Literal('only'),
    risk: Type.Literal('human-required'),
    id: Identifier,
    digest: Digest,
    scenario: FixtureMode,
    expiresAt: Type.String({ maxLength: 24 }),
    context: FixtureContext,
  },
  { additionalProperties: false },
);
export type FixturePlan = Static<typeof FixturePlan>;
export const FixtureResult = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    scenario: FixtureMode,
    value: Type.Literal(42),
    checkId: Type.Literal('studio.fixture'),
  },
  { additionalProperties: false },
);
