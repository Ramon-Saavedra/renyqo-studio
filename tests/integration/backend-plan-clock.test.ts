import { it, expect, vi } from 'vitest';
import { backendFixture } from '../helpers/backend-fixture.mjs';

it('G11/G12 plan sealing uses one clock observation and preserves the exact 120 second lifetime', async () => {
  const fixture = await backendFixture();
  const capture = await fixture.repository.capture();
  const runtime = await fixture.open();
  const now = Date.now();
  try {
    runtime.registerHuman('fixture-human');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    vi.spyOn(Date, 'now').mockReturnValue(now + 1);
    const plan = runtime.seal('fixture-human', 'success');
    expect(plan.checkId).toBe('studio.fixture');
    const backend = runtime.store.sealBackend('fixture-human', capture.context);
    expect(backend.checkId).toBe('be.format.file');
    const rows = runtime.store.db.prepare('SELECT created_at,expires_at FROM plans').all();
    expect(rows).toHaveLength(2);
    for (const row of rows)
      expect(Date.parse(row.expires_at) - Date.parse(row.created_at)).toBe(120000);
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await runtime.close();
  }
}, 15000);
