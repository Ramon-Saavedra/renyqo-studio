import { Type } from '@sinclair/typebox';
export const SchemaVersion = Type.Literal(1);
export const Identifier = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: '^[a-zA-Z0-9][a-zA-Z0-9._:-]*$',
});
export const Digest = Type.String({ pattern: '^[a-f0-9]{64}$', minLength: 64, maxLength: 64 });
