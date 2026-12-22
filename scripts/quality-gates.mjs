import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** Fixed mandatory checks. Root injection is used only by isolated orchestration tests. */
export function runQuality(root, node, env = process.env) {
  const gates = [
    {
      name: 'format:check',
      args: ['node_modules/prettier/bin/prettier.cjs', '--check', '.'],
      required: ['.prettierrc.json', '.prettierignore'],
    },
    { name: 'native-style', args: ['scripts/check-native-style.mjs'], required: [] },
    {
      name: 'eslint',
      args: ['scripts/lint-js.mjs'],
      required: [
        'eslint.config.mjs',
        'node_modules/eslint/lib/api.js',
        'node_modules/globals/package.json',
      ],
    },
    { name: 'boundaries', args: ['scripts/check-boundaries.mjs'], required: [] },
  ];
  if (!fs.statSync(node).isFile()) throw Error('Quality Node executable missing');
  for (const gate of gates) {
    try {
      for (const relative of [gate.args[0], ...gate.required]) {
        if (!fs.statSync(path.join(root, relative)).isFile())
          throw Error('Required quality file is not regular: ' + relative);
      }
    } catch (error) {
      console.error(JSON.stringify({ gate: gate.name, result: 'FAIL', phase: 'preflight' }));
      throw error;
    }
  }
  for (const gate of gates) {
    const started = performance.now();
    console.log(JSON.stringify({ gate: gate.name, result: 'START' }));
    const result = spawnSync(node, gate.args, {
      cwd: root,
      env,
      shell: false,
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 4 * 1048576,
    });
    process.stdout.write(result.stdout ?? '');
    process.stderr.write(result.stderr ?? '');
    const passed = !result.error && result.status === 0 && result.signal === null;
    console.log(
      JSON.stringify({
        gate: gate.name,
        result: passed ? 'PASS' : 'FAIL',
        exit: result.status,
        signal: result.signal,
        elapsedMs: performance.now() - started,
      }),
    );
    if (!passed)
      throw Error('Mandatory quality gate failed: ' + gate.name, { cause: result.error });
  }
}
