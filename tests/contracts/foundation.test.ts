import { describe, it, expect } from 'vitest';
import { parse, Principal, Digest } from '../../packages/contracts/src/index.js';
import { assertRunTransition } from '../../packages/engine/src/index.js';
describe('foundation contracts', () => {
  it('rejects unknown fields and agent impersonation', () => {
    expect(() =>
      parse(Principal, { schemaVersion: 1, id: 'a', kind: 'agent', scopes: [], human: true }),
    ).toThrow();
    expect(() =>
      parse(Principal, { schemaVersion: 1, id: 'a', kind: 'system', scopes: [] }),
    ).toThrow();
  });
  it('rejects malformed digests', () => {
    expect(() => parse(Digest, 'abc')).toThrow();
  });
  it('rejects terminal revival and cancellation success', () => {
    expect(() => assertRunTransition('passed', 'running')).toThrow();
    expect(() => assertRunTransition('cancel-requested', 'passed')).toThrow();
    assertRunTransition('running', 'passed');
  });
});
