import { parse, FixtureMode, type FixtureContext } from '@studio/contracts';
/** JSON encoding for sealed fixture identity. Object key order cannot change a plan fingerprint. */
export function canonicalJson(value: unknown, depth = 0): string {
  if (depth > 8) throw Error('Snapshot nesting limit');
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length > 32) throw Error('Snapshot array limit');
    return '[' + value.map((item) => canonicalJson(item, depth + 1)).join(',') + ']';
  }
  if (typeof value === 'object') {
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
      throw Error('Non-JSON snapshot object');
    const object = value as Record<string, unknown>,
      keys = Object.keys(object).sort();
    if (keys.length > 32) throw Error('Snapshot object limit');
    return (
      '{' +
      keys
        .map((key) => JSON.stringify(key) + ':' + canonicalJson(object[key], depth + 1))
        .join(',') +
      '}'
    );
  }
  throw Error('Unsupported snapshot value');
}
export function fixturePlanSnapshot(
  scenario: FixtureMode,
  context: FixtureContext,
  createdAt: string,
  expiresAt: string,
) {
  parse(FixtureMode, scenario);
  if (
    new Date(createdAt).toISOString() !== createdAt ||
    new Date(expiresAt).toISOString() !== expiresAt ||
    Date.parse(expiresAt) <= Date.parse(createdAt) ||
    Date.parse(expiresAt) - Date.parse(createdAt) > 120000
  )
    throw Error('Invalid plan lifetime');
  return {
    definition: {
      id: 'studio.fixture',
      version: 1,
      scope: 'private-fixture',
      risk: 'human-required',
    },
    parameters: { scenario },
    context,
    scope: ['private-fixture'],
    createdAt,
    expiresAt,
  };
}
