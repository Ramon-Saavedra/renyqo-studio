import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { BoundedLogs } from '../../packages/platform-node/src/bounded-logs.js';
it('RES08 rotates at 8 MiB, preserves bytes and closes handles idempotently', () => {
  const directory = fs.mkdtempSync(path.join(process.env.STUDIO_TEST_TMP!, 'log-rotation-'));
  const logs = new BoundedLogs(directory),
    chunk = 'x'.repeat(1024 ** 2);
  for (let index = 0; index < 9; index++) logs.write('out', chunk);
  logs.close();
  logs.close();
  expect(fs.statSync(path.join(directory, 'stdout.log')).size).toBe(8 * 1024 ** 2);
  expect(fs.statSync(path.join(directory, 'stdout-1.log')).size).toBe(1024 ** 2);
  expect(logs.names).toHaveLength(3);
});
it('RES08 never allocates a ninth segment and propagates incomplete logging', () => {
  const directory = fs.mkdtempSync(path.join(process.env.STUDIO_TEST_TMP!, 'log-quota-'));
  let written = 0;
  const logs = new BoundedLogs(directory, (_, part) => {
    written += Buffer.byteLength(part);
  });
  const chunk = 'x'.repeat(1024 ** 2);
  try {
    for (let index = 0; index < 56; index++) logs.write('out', chunk);
    expect(() => logs.write('out', 'overflow')).toThrow('LOG_LIMIT');
    expect(logs.names).toHaveLength(8);
    expect(written).toBe(56 * 1024 ** 2);
  } finally {
    logs.close();
  }
});
