import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { lintJavaScript } from '../../scripts/lint-js.mjs';
import { checkNativeStyle } from '../../scripts/check-native-style.mjs';

const temporary = process.env.STUDIO_TEST_TMP;
if (!temporary) throw Error('Private fixture directory required');

function fixture(omit = '', failing = '') {
  const root = fs.mkdtempSync(path.join(temporary!, 'quality-negative-'));
  const inputs: Record<string, string> = {
    '.prettierrc.json': '{}',
    '.prettierignore': '',
    'eslint.config.mjs': 'export default [];',
    'node_modules/prettier/bin/prettier.cjs': 'console.log("format invoked");',
    'scripts/check-native-style.mjs': 'console.log("native invoked");',
    'scripts/lint-js.mjs': 'console.log("eslint invoked");',
    'scripts/check-boundaries.mjs': 'console.log("boundaries invoked");',
    'node_modules/eslint/lib/api.js': '// dependency presence fixture',
    'node_modules/globals/package.json': '{}',
  };
  for (const [name, content] of Object.entries(inputs)) {
    if (name === omit) continue;
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, name === failing ? 'process.exitCode = 7;' : content);
  }
  return root;
}

function quality(root: string, node = process.execPath) {
  return spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import {runQuality} from ${JSON.stringify(pathToFileURL(path.resolve('scripts/quality-gates.mjs')).href)};runQuality(${JSON.stringify(root)},${JSON.stringify(node)});`,
    ],
    { encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000 },
  );
}

it('C1 every mandatory quality gate executes and reports its result', () => {
  const result = quality(fixture());
  expect(result.status).toBe(0);
  for (const gate of ['format:check', 'native-style', 'eslint', 'boundaries'])
    expect(result.stdout).toContain(`"gate":"${gate}","result":"PASS"`);
});

it('C1 missing required config, checker, dependency or executable fails before validation', () => {
  for (const missing of [
    '.prettierrc.json',
    '.prettierignore',
    'eslint.config.mjs',
    'scripts/check-native-style.mjs',
    'scripts/lint-js.mjs',
    'scripts/check-boundaries.mjs',
    'node_modules/prettier/bin/prettier.cjs',
    'node_modules/eslint/lib/api.js',
    'node_modules/globals/package.json',
  ]) {
    const result = quality(fixture(missing));
    expect(result.status, missing).not.toBe(0);
    expect(result.stderr).toContain('FAIL');
    expect(result.stdout).not.toContain('"result":"PASS"');
  }
  expect(quality(fixture(), path.join(temporary!, 'absent-node.exe')).status).not.toBe(0);
});

it('C1 failing mandatory checker cannot produce a quality PASS', () => {
  for (const checker of [
    'node_modules/prettier/bin/prettier.cjs',
    'scripts/check-native-style.mjs',
    'scripts/lint-js.mjs',
    'scripts/check-boundaries.mjs',
  ]) {
    const result = quality(fixture('', checker));
    expect(result.status, checker).not.toBe(0);
    expect(result.stdout).toContain('"result":"FAIL"');
    expect(result.stderr).toContain('Mandatory quality gate failed');
  }
});

it('C1 actual ESLint rejects undefined variables, warnings and ignored intended JS files', async () => {
  for (const scenario of ['undefined', 'warning', 'ignored']) {
    const root = fs.mkdtempSync(path.join(temporary!, 'eslint-negative-'));
    fs.writeFileSync(
      path.join(root, 'eslint.config.mjs'),
      `export default [${scenario === 'ignored' ? "{ignores:['sample.js']}," : ''}{files:['**/*.js','**/*.mjs'],rules:{'no-undef':'error','no-unused-vars':'warn'}}];`,
    );
    fs.writeFileSync(
      path.join(root, 'sample.js'),
      scenario === 'warning' ? 'const unused = 1;' : 'unknownQualityVariable();',
    );
    await expect(lintJavaScript(root)).rejects.toThrow();
  }
});

it('C1 native coverage includes scripts PowerShell and handles comments/strings without semicolon heuristics', () => {
  const root = fs.mkdtempSync(path.join(temporary!, 'native-style-'));
  for (const name of [
    'native/windows-job-host/JobHost.cs',
    'native/windows-job-host/build.ps1',
    'scripts/check-acl.ps1',
    'scripts/provision-tools.ps1',
    'scripts/other-tool.ps1',
  ]) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(
      path.join(root, name),
      '// strings and comments; may contain; many semicolons;\n',
    );
  }
  expect(() => checkNativeStyle(root)).not.toThrow();
  fs.writeFileSync(path.join(root, 'scripts/other-tool.ps1'), 'bad\r\n');
  expect(() => checkNativeStyle(root)).toThrow('LF');
});
