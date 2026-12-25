import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { backendFixture } from '../helpers/backend-fixture.mjs';

it('G12 preflight rejects incorrect identity, missing or ignored targets, tool mismatch and untracked executable configuration', async () => {
  const fixture = await backendFixture();
  const target = path.join(fixture.directory, 'src/main.ts');
  fixture.identity.remote = 'https://example.invalid/other';
  await expect(fixture.repository.capture()).rejects.toThrow('identity mismatch');
  fixture.identity.remote = 'https://github.com/Ramon-Saavedra/renyqo-app';
  const bytes = fs.readFileSync(target);
  fs.unlinkSync(target);
  await expect(fixture.repository.capture()).rejects.toThrow();
  fs.writeFileSync(target, bytes);
  const ignore = path.join(fixture.directory, '.prettierignore');
  fs.writeFileSync(ignore, 'src/main.ts\n');
  await expect(fixture.repository.capture()).rejects.toThrow('ignored');
  fs.unlinkSync(ignore);
  const config = path.join(fixture.directory, 'src/.prettierrc.js');
  fs.writeFileSync(config, 'throw Error("configuration must not execute");');
  await expect(fixture.repository.capture()).rejects.toThrow(
    'Unsupported formatting configuration',
  );
  fs.unlinkSync(config);
  const nodeProfile = path.join(fixture.directory, '.nvmrc');
  fs.writeFileSync(nodeProfile, '24.14.0\n');
  await expect(fixture.repository.capture()).rejects.toThrow('runtime profile mismatch');
  fs.writeFileSync(nodeProfile, '22.24.0\n');
  const pkgFile = path.join(fixture.directory, 'node_modules/prettier/package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  pkg.version = '0.0.0';
  fs.writeFileSync(pkgFile, JSON.stringify(pkg));
  await expect(fixture.repository.capture()).rejects.toThrow('identity/version mismatch');
}, 30000);

it('G12 denies linked targets and modified formatter code before loading external metadata', async () => {
  const fixture = await backendFixture();
  const target = path.join(fixture.directory, 'src/main.ts');
  const outside = path.join(fixture.state, 'outside.ts');
  fs.writeFileSync(outside, 'export const value = 1;\n');
  fs.unlinkSync(target);
  fs.linkSync(outside, target);
  await expect(fixture.repository.capture()).rejects.toThrow('file identity denied');
  fs.unlinkSync(target);
  fs.writeFileSync(target, 'export const value = 1;\n');
  const entry = path.join(fixture.directory, 'node_modules/prettier/index.mjs');
  fs.appendFileSync(entry, '\nthrow Error("untrusted formatter code must not execute");\n');
  await expect(fixture.repository.capture()).rejects.toThrow('integrity mismatch');
}, 30000);

it('G12 rejects authorization and input drift before creating an attempt', async () => {
  const fixture = await backendFixture();
  const runtime = await fixture.open();
  try {
    runtime.registerHuman('fixture-human');
    const plan = await runtime.sealBackend('fixture-human');
    expect(() =>
      runtime.store.enqueue(
        'fixture-human',
        plan.id,
        plan.digest,
        'missing-approval',
        'unauthorized',
      ),
    ).toThrow();
    const approval = runtime.store.approve('fixture-human', plan.id, plan.digest);
    const run = runtime.store.enqueue(
      'fixture-human',
      plan.id,
      plan.digest,
      approval,
      'drift-before',
    );
    fs.appendFileSync(
      path.join(fixture.directory, 'src/main.ts'),
      '// changed after authorization\n',
    );
    await expect(runtime.prepare(run.id)).rejects.toThrow('PLAN_STALE');
    expect(runtime.store.db.prepare('SELECT count(*) n FROM attempts').get()).toMatchObject({
      n: 0,
    });
    runtime.cancel(run.id);
  } finally {
    await runtime.close();
  }
}, 30000);

it('G12 post-execution drift preserves actual end context and invalidates acceptance', async () => {
  const fixture = await backendFixture();
  const capture = fixture.repository.capture.bind(fixture.repository);
  let captures = 0;
  fixture.repository.capture = async () => {
    if (++captures === 3)
      fs.appendFileSync(
        path.join(fixture.directory, 'src/main.ts'),
        '// changed after process closure\n',
      );
    return capture();
  };
  const runtime = await fixture.open();
  try {
    runtime.registerHuman('fixture-human');
    const plan = await runtime.sealBackend('fixture-human');
    const approval = runtime.store.approve('fixture-human', plan.id, plan.digest);
    const run = runtime.store.enqueue(
      'fixture-human',
      plan.id,
      plan.digest,
      approval,
      'drift-after',
    );
    await runtime.prepare(run.id);
    const result = await runtime.run(run.id);
    expect(result.status).toBe('unknown');
    expect(result.result).toMatchObject({ accepted: false, outcome: 'input-drift' });
    const attempt = runtime.store.db
      .prepare('SELECT start_fingerprint,end_fingerprint FROM attempts')
      .get();
    expect(attempt.end_fingerprint).not.toBe(attempt.start_fingerprint);
    expect(result.cleanupStatus).toBe('complete');
  } finally {
    await runtime.close();
  }
}, 30000);

it('G12 preserves real formatter exit two as an error without acceptance', async () => {
  const fixture = await backendFixture();
  fs.writeFileSync(path.join(fixture.directory, 'src/main.ts'), 'export const = ;\n');
  const runtime = await fixture.open();
  try {
    runtime.registerHuman('fixture-human');
    const plan = await runtime.sealBackend('fixture-human');
    const approval = runtime.store.approve('fixture-human', plan.id, plan.digest);
    const run = runtime.store.enqueue(
      'fixture-human',
      plan.id,
      plan.digest,
      approval,
      'formatter-error',
    );
    await runtime.prepare(run.id);
    const result = await runtime.run(run.id);
    expect(result.status).toBe('failed');
    expect(result.result).toMatchObject({
      accepted: false,
      outcome: 'formatter-error',
      result: { exitCode: 2 },
    });
    expect(result.cleanupStatus).toBe('complete');
  } finally {
    await runtime.close();
  }
}, 30000);

it('G12 serial ownership and cancellation close only the owned formatter Job', async () => {
  const fixture = await backendFixture();
  const runtime = await fixture.open();
  try {
    runtime.registerHuman('fixture-human');
    const plan = await runtime.sealBackend('fixture-human');
    const approval = runtime.store.approve('fixture-human', plan.id, plan.digest);
    const first = runtime.store.enqueue(
      'fixture-human',
      plan.id,
      plan.digest,
      approval,
      'cancel-first',
    );
    const second = runtime.store.enqueue(
      'fixture-human',
      plan.id,
      plan.digest,
      approval,
      'blocked-second',
    );
    await runtime.prepare(first.id);
    await runtime.prepare(second.id);
    const pending = runtime.run(first.id);
    expect(() => runtime.run(second.id)).toThrow('RESOURCE_UNAVAILABLE');
    runtime.cancel(first.id);
    runtime.cancel(second.id);
    const result = await pending;
    expect(result.status).toBe('canceled');
    expect(result.cleanupStatus).toBe('complete');
    expect(result.result).toMatchObject({ accepted: false });
    expect(
      runtime.store.db
        .prepare('SELECT count(*) n FROM resource_leases WHERE released_at IS NULL')
        .get(),
    ).toMatchObject({ n: 0 });
  } finally {
    await runtime.close();
  }
}, 30000);

it('G12 resource admission rejects an insufficient private-fixture budget without creating an attempt', async () => {
  const fixture = await backendFixture();
  const runtime = await fixture.open({
    metrics: () => ({
      availableMemory: 5 * 1024 ** 3,
      freeDisk: 100 * 1024 ** 3,
      diskCapacity: 500 * 1024 ** 3,
      cpuBusy: 0,
    }),
  });
  try {
    runtime.registerHuman('fixture-human');
    const plan = await runtime.sealBackend('fixture-human');
    const approval = runtime.store.approve('fixture-human', plan.id, plan.digest);
    const run = runtime.store.enqueue('fixture-human', plan.id, plan.digest, approval, 'admission');
    await runtime.prepare(run.id);
    expect(() => runtime.run(run.id)).toThrow('RESOURCE_UNAVAILABLE');
    expect(runtime.lastAdmission?.reason).toBe('memory');
    expect(runtime.store.db.prepare('SELECT count(*) n FROM attempts').get()).toMatchObject({
      n: 0,
    });
    runtime.cancel(run.id);
  } finally {
    await runtime.close();
  }
}, 30000);

it('G12 native input pins deny mutation before resume and preserve the approved target', async () => {
  const fixture = await backendFixture();
  const runtime = await fixture.open();
  const target = path.join(fixture.directory, 'src/main.ts');
  const original = fs.readFileSync(target, 'utf8');
  const identify = runtime.store.identify.bind(runtime.store);
  let pinObserved = false;
  runtime.store.identify = (active, identity) => {
    expect(() => fs.writeFileSync(target, 'unapproved mutation')).toThrow();
    pinObserved = true;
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
      'native-pins',
    );
    await runtime.prepare(run.id);
    const result = await runtime.run(run.id);
    expect(pinObserved).toBe(true);
    expect(result.status).toBe('passed');
    expect(fs.readFileSync(target, 'utf8')).toBe(original);
  } finally {
    await runtime.close();
  }
}, 30000);

it('G12 transient newly created ignore configuration cannot disappear into trusted acceptance', async () => {
  const fixture = await backendFixture();
  const runtime = await fixture.open();
  const identify = runtime.store.identify.bind(runtime.store);
  runtime.store.identify = (active, identity) => {
    const ignore = path.join(fixture.directory, '.prettierignore');
    fs.writeFileSync(ignore, 'src/main.ts\n');
    fs.unlinkSync(ignore);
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
      'transient-ignore',
    );
    await runtime.prepare(run.id);
    const result = await runtime.run(run.id);
    expect(result.status).toBe('unknown');
    expect(result.result).toMatchObject({
      accepted: false,
      outcome: 'input-drift',
      result: { inputsChangedDuringExecution: true },
    });
    expect(result.cleanupStatus).toBe('complete');
  } finally {
    await runtime.close();
  }
}, 30000);
