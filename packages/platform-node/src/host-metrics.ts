import fs from 'node:fs';
import os from 'node:os';
import type { FixtureBudget } from '@studio/engine';
/** Samples only on admission or while an owned execution is active; no idle timer. */
export function hostMetrics(directory: string): () => FixtureBudget {
  const cpu = () =>
    os.cpus().reduce(
      (sum, cpu) => ({
        idle: sum.idle + cpu.times.idle,
        total: sum.total + Object.values(cpu.times).reduce((a, b) => a + b, 0),
      }),
      { idle: 0, total: 0 },
    );
  let previous = cpu();
  return () => {
    const next = cpu(),
      total = next.total - previous.total,
      idle = next.idle - previous.idle;
    previous = next;
    const disk = fs.statfsSync(directory);
    return {
      availableMemory: os.freemem(),
      freeDisk: Number(disk.bavail) * Number(disk.bsize),
      diskCapacity: Number(disk.blocks) * Number(disk.bsize),
      cpuBusy: total > 0 && idle >= 0 ? Math.max(0, Math.min(1, 1 - idle / total)) : Number.NaN,
    };
  };
}
