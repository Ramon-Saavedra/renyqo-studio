import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { backendFixture } from '../helpers/backend-fixture.mjs';

it('G12 real formatter preserves existing Backend and inherited caches while creating no private cache', async () => {
  const fixture = await backendFixture();
  const cache = path.join(fixture.directory, 'node_modules/.cache/prettier/.prettier-cache');
  const foreign = path.join(fixture.state, 'foreign/prettier/.prettier-cache');
  for (const file of [cache, foreign]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'existing-cache-sentinel\n');
  }
  const prior = process.env.CACHE_DIR;
  process.env.CACHE_DIR = path.join(fixture.state, 'foreign');
  const runtime = await fixture.open();
  try {
    runtime.registerHuman('fixture-human');
    const plan = await runtime.sealBackend('fixture-human');
    expect(plan.context).toMatchObject({ policyVersion: 2, backendCache: { state: 'protected' } });
    const approval = runtime.store.approve('fixture-human', plan.id, plan.digest);
    const run = runtime.store.enqueue(
      'fixture-human',
      plan.id,
      plan.digest,
      approval,
      'cache-preservation',
    );
    await runtime.prepare(run.id);
    const result = await runtime.run(run.id);
    expect(result.status, JSON.stringify(result)).toBe('passed');
    expect(result.cleanupStatus).toBe('complete');
    expect(result.result).toMatchObject({
      accepted: true,
      result: { cachePolicy: { version: 2, enabled: false, noCacheCreated: true } },
    });
    for (const file of [cache, foreign])
      expect(fs.readFileSync(file, 'utf8')).toBe('existing-cache-sentinel\n');
    const evidence = result.result as {
      result: {
        cachePolicy: {
          expectedLookup: string;
          derivedEnvironment: { CACHE_DIR: string; NODE_DISABLE_COMPILE_CACHE: string };
        };
      };
    };
    const policy = evidence.result.cachePolicy;
    expect(policy.expectedLookup).toBe(
      path.join(policy.derivedEnvironment.CACHE_DIR, 'prettier/.prettier-cache'),
    );
    expect(fs.existsSync(path.dirname(policy.expectedLookup))).toBe(false);
    expect(policy.derivedEnvironment.NODE_DISABLE_COMPILE_CACHE).toBe('1');
    expect(fs.readdirSync(policy.derivedEnvironment.CACHE_DIR)).toEqual([]);
    expect(runtime.store.db.prepare('SELECT policy_version FROM plans').get()).toMatchObject({
      policy_version: 2,
    });
    const versions = runtime.store.db
      .prepare('SELECT DISTINCT policy_version FROM managed_resources')
      .all();
    expect(versions).toEqual([{ policy_version: 2 }]);
  } finally {
    await runtime.close();
    if (prior === undefined) delete process.env.CACHE_DIR;
    else process.env.CACHE_DIR = prior;
  }
}, 30000);

it('G12 existing cache handles deny write and deletion before the formatter resumes', async () => {
  const fixture = await backendFixture();
  const cache = path.join(fixture.directory, 'node_modules/.cache/prettier/.prettier-cache');
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, 'pinned-existing-cache\n');
  const runtime = await fixture.open();
  const identify = runtime.store.identify.bind(runtime.store);
  let observed = false;
  runtime.store.identify = (active, identity) => {
    expect(() => fs.writeFileSync(cache, 'must-not-write')).toThrow();
    expect(() => fs.unlinkSync(cache)).toThrow();
    observed = true;
    identify(active, identity);
  };
  try {
    runtime.registerHuman('fixture-human');
    const plan = await runtime.sealBackend('fixture-human');
    const approval = runtime.store.approve('fixture-human', plan.id, plan.digest);
    const run = runtime.store.enqueue(
      'fixture-human',
      plan.id,
      plan.digest,
      approval,
      'cache-pins',
    );
    await runtime.prepare(run.id);
    const result = await runtime.run(run.id);
    expect(observed).toBe(true);
    expect(result.status).toBe('passed');
    expect(fs.readFileSync(cache, 'utf8')).toBe('pinned-existing-cache\n');
    expect(result.cleanupStatus).toBe('complete');
  } finally {
    await runtime.close();
  }
}, 30000);
