import { Type, type Static } from '@sinclair/typebox';
import { Digest, Identifier } from './primitives.js';
import { FixtureContext, FixturePlan, FixturePlanRequest } from './fixture.js';

export const BackendFormatRequest = Type.Object(
  { schemaVersion: Type.Literal(1), checkId: Type.Literal('be.format.file') },
  { additionalProperties: false },
);
export const BackendContext = Type.Object(
  {
    checkId: Type.Literal('be.format.file'),
    installationId: Identifier,
    helperSha256: Digest,
    repository: Type.String({ maxLength: 1024 }),
    remote: Type.String({ maxLength: 256 }),
    branch: Type.String({ maxLength: 256 }),
    commit: Type.String({ pattern: '^[a-f0-9]{40}$' }),
    workingTreeSha256: Digest,
    workingTree: Type.String({ maxLength: 16384 }),
    target: Type.Literal('src/main.ts'),
    targetSha256: Digest,
    configurationSha256: Digest,
    lockSha256: Digest,
    nodeSha256: Digest,
    nodeExecutable: Type.String({ maxLength: 1024 }),
    formatterEntrypoint: Type.String({ maxLength: 1024 }),
    formatterVersion: Type.Literal('3.10.3'),
    formatterSha256: Digest,
    inputsSha256: Digest,
    policyVersion: Type.Literal(2),
    cachePolicy: Type.Literal('disabled-private-attempt'),
    backendCache: Type.Object(
      {
        path: Type.String({ maxLength: 1024 }),
        state: Type.Union([Type.Literal('absent'), Type.Literal('protected')]),
        sha256: Type.Optional(Digest),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
export type BackendContext = Static<typeof BackendContext>;
export const ExecutionContext = Type.Union([FixtureContext, BackendContext]);
export type ExecutionContext = Static<typeof ExecutionContext>;
export const BackendFormatPlan = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    checkId: Type.Literal('be.format.file'),
    stepKey: Type.Literal('only'),
    risk: Type.Literal('safe-local'),
    id: Identifier,
    digest: Digest,
    expiresAt: Type.String({ maxLength: 24 }),
    context: BackendContext,
  },
  { additionalProperties: false },
);
export type BackendFormatPlan = Static<typeof BackendFormatPlan>;
export const ExecutionPlan = Type.Union([FixturePlan, BackendFormatPlan]);
export type ExecutionPlan = Static<typeof ExecutionPlan>;
export const PlanRequest = Type.Union([FixturePlanRequest, BackendFormatRequest]);
