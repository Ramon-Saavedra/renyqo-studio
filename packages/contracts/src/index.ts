import type { Static, TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
export * from './primitives.js';
export * from './runs.js';
export * from './events.js';
export * from './errors.js';
export function parse<T extends TSchema>(schema: T, input: unknown): Static<T> {
  if (!Value.Check(schema, input)) throw new TypeError('Invalid contract input');
  return input as Static<T>;
}
export * from './fixture.js';
export * from './local-api.js';

export * from './backend-format.js';
