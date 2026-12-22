import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isolateSvelte } from '../../scripts/isolate-svelte.mjs';
it('G11 semantic Svelte/TypeScript7 checker rejects a component type error, then accepts its correction in a private fixture', () => {
  const directory = fs.mkdtempSync(path.join(process.env.STUDIO_TEST_TMP!, 'semantic-'));
  fs.mkdirSync(path.join(directory, 'node_modules/@sveltejs'), { recursive: true });
  for (const name of ['@sveltejs/ts-content-mapper'])
    fs.symlinkSync(
      fs.realpathSync(path.resolve('apps/ui/node_modules', name)),
      path.join(directory, 'node_modules', name),
      'junction',
    );
  fs.writeFileSync(
    path.join(directory, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        strict: true,
        types: ['svelte'],
        lib: ['ES2022', 'DOM'],
        noEmit: true,
      },
      contentMappers: [{ package: '@sveltejs/ts-content-mapper' }],
      include: ['*.ts', '*.svelte'],
    }),
  );
  fs.writeFileSync(
    path.join(directory, 'main.ts'),
    "import App from './App.svelte';export default App;",
  );
  const isolated = isolateSvelte(process.cwd(), directory);
  const sourceTypes = path.join(isolated.source, 'types/index.d.ts');
  const copiedTypes = path.join(isolated.target, 'types/index.d.ts');
  const originalTypes = fs.readFileSync(sourceTypes, 'utf8');
  expect(fs.readFileSync(copiedTypes, 'utf8')).toBe(originalTypes);
  expect(fs.statSync(copiedTypes, { bigint: true }).ino).not.toBe(
    fs.statSync(sourceTypes, { bigint: true }).ino,
  );
  const component = path.join(directory, 'App.svelte');
  fs.writeFileSync(
    component,
    "<script lang='ts'>let value:number='semantic-negative';</script><p>{value}</p>",
  );
  const check = () =>
    spawnSync(
      process.execPath,
      [
        path.resolve('node_modules/svelte-check/bin/svelte-check'),
        '--workspace',
        directory,
        '--tsconfig',
        path.join(directory, 'tsconfig.json'),
        '--fail-on-warnings',
      ],
      {
        cwd: directory,
        env: process.env,
        timeout: 20000,
        maxBuffer: 65536,
        windowsHide: true,
        shell: false,
      },
    );
  const rejected = check();
  expect(rejected.status).toBe(1);
  expect(rejected.stdout.toString()).toContain('App.svelte');
  expect(rejected.stdout.toString()).toContain("Type 'string' is not assignable to type 'number'");
  fs.writeFileSync(component, "<script lang='ts'>let value:number=42;</script><p>{value}</p>");
  const accepted = check();
  isolated.verifySourceUnchanged();
  expect(fs.readFileSync(sourceTypes, 'utf8')).toBe(originalTypes);
  expect(fs.readFileSync(copiedTypes, 'utf8')).not.toBe(originalTypes);
  expect(accepted.status, accepted.stdout.toString() + accepted.stderr.toString()).toBe(0);
}, 45000);
