export interface FixtureBudget {
  availableMemory: number;
  freeDisk: number;
  diskCapacity: number;
  cpuBusy: number;
}
export function fixtureAdmission(metrics: FixtureBudget): 'ready' | 'memory' | 'disk' | 'cpu' {
  if (
    !Number.isFinite(metrics.cpuBusy) ||
    metrics.cpuBusy < 0 ||
    metrics.cpuBusy > 1 ||
    metrics.cpuBusy > 0.75
  )
    return 'cpu';
  if (metrics.availableMemory < 6.5 * 1024 ** 3) return 'memory';
  if (metrics.freeDisk - 512 * 1024 ** 2 < Math.max(20 * 1024 ** 3, metrics.diskCapacity * 0.1))
    return 'disk';
  return 'ready';
}
export const hardMemoryPressure = (available: number) => available < 3 * 1024 ** 3;

export function sustainedMemoryPressure(
  state: { lowSince: number | null },
  available: number,
  now: number,
): boolean {
  if (!hardMemoryPressure(available)) {
    state.lowSince = null;
    return false;
  }
  if (state.lowSince === null) state.lowSince = now;
  return now - state.lowSince >= 10000;
}
