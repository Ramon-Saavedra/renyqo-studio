import { it, expect } from 'vitest';
import { parse, BackendFormatRequest } from '@studio/contracts';
import { backendFormatDefinition, classifyBackendFormat } from '@studio/engine';
import { BackendRepository } from '@studio/platform-node';
import path from 'node:path';

it('G12 fixed production profile rejects a caller-selected executable', () => {
  expect(() =>
    BackendRepository.forInstallation(
      path.join(process.env.LOCALAPPDATA!, 'RenyqoStudio'),
      process.cwd(),
      'C:/Windows/System32/cmd.exe',
      'test-installation',
      '0'.repeat(64),
    ),
  ).toThrow('Runtime identity mismatch');
});

it('G12 accepts only the versioned literal Backend capability without arguments or paths', () => {
  expect(parse(BackendFormatRequest, { schemaVersion: 1, checkId: 'be.format.file' }).checkId).toBe(
    'be.format.file',
  );
  for (const extra of [
    { argv: ['--write'] },
    { target: '../other.ts' },
    { cwd: 'C:/other' },
    { env: {} },
    { version: 2 },
  ])
    expect(() =>
      parse(BackendFormatRequest, { schemaVersion: 1, checkId: 'be.format.file', ...extra }),
    ).toThrow();
  expect(backendFormatDefinition.arguments).toEqual(['--check', 'src/main.ts']);
  expect(Object.isFrozen(backendFormatDefinition.arguments)).toBe(true);
  expect(backendFormatDefinition.memoryBytes).toBe(512 * 1024 ** 2);
  expect(backendFormatDefinition.timeoutMs).toBe(120000);
});

it('G12 distinguishes formatter differences and tool errors from complete clean evidence', () => {
  const base = {
    stdout: 'Checking formatting...\nAll matched files use Prettier code style!\n',
    stderr: '',
    complete: true,
    unchanged: true,
    reason: 'exit',
  };
  expect(classifyBackendFormat({ ...base, exitCode: 0 }).status).toBe('passed');
  expect(
    classifyBackendFormat({
      ...base,
      exitCode: 1,
      stdout: 'Checking formatting...\n',
      stderr:
        '[warn] src/main.ts\n[warn] Code style issues found in the above file. Run Prettier with --write to fix.\n',
    }).outcome,
  ).toBe('format-difference');
  expect(classifyBackendFormat({ ...base, exitCode: 2 }).outcome).toBe('formatter-error');
  for (const changed of [
    { complete: false },
    { unchanged: false },
    { stdout: '' },
    { exitCode: 9 },
    { reason: 'timeout' },
    { reason: 'cancel' },
  ])
    expect(classifyBackendFormat({ ...base, exitCode: 0, ...changed }).status).not.toBe('passed');
});
