import type { RunState } from '@studio/contracts';
const transitions: Readonly<Record<RunState, readonly RunState[]>> = {
  queued: ['running', 'cancel-requested', 'blocked', 'canceled', 'interrupted', 'unknown'],
  running: ['cancel-requested', 'passed', 'failed', 'canceled', 'interrupted', 'unknown'],
  'cancel-requested': ['canceled', 'failed', 'interrupted', 'unknown'],
  passed: [],
  failed: [],
  canceled: [],
  interrupted: [],
  blocked: [],
  unknown: [],
};
export function assertRunTransition(from: RunState, to: RunState): void {
  if (!transitions[from].includes(to)) throw new Error('Invalid run transition');
}
export { fixtureAdmission, hardMemoryPressure } from './admission.js';
export type { FixtureBudget } from './admission.js';
export { sustainedMemoryPressure } from './admission.js';
export { canonicalJson, fixturePlanSnapshot } from './fixture-plan.js';

export {
  backendFormatDefinition,
  backendPlanSnapshot,
  classifyBackendFormat,
} from './backend-format.js';
