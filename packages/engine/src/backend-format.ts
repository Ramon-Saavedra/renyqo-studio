import type { BackendContext } from '@studio/contracts';

/** Versioned literal capability; callers cannot supply executable, arguments, or paths. */
export const backendFormatDefinition = Object.freeze({
  id: 'be.format.file',
  version: 1,
  repositoryRole: 'backend',
  risk: 'R0',
  environmentProfile: 'E0',
  policyVersion: 2,
  derivedEnvironment: Object.freeze({
    CACHE_DIR: 'fresh-private-attempt',
    NODE_DISABLE_COMPILE_CACHE: '1',
  }),
  cachePolicy: 'disabled-private-attempt',
  target: 'src/main.ts',
  formatterVersion: '3.10.3',
  arguments: Object.freeze(['--check', 'src/main.ts']),
  memoryBytes: 512 * 1024 ** 2,
  cpuTokens: 1,
  timeoutMs: 120000,
  parserVersion: 1,
  freshExecutionRequired: true,
  reusePolicy: 'disabled',
});

export function backendPlanSnapshot(context: BackendContext, createdAt: string, expiresAt: string) {
  return {
    definition: backendFormatDefinition,
    parameters: {},
    context,
    scope: ['backend:src/main.ts'],
    createdAt,
    expiresAt,
  };
}

/** Exit zero alone does not demonstrate that one eligible file was checked. */
export function classifyBackendFormat(value: {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  complete: boolean;
  unchanged: boolean;
  reason: string;
}) {
  if (value.reason === 'cancel') return { status: 'canceled', outcome: 'canceled' } as const;
  if (!value.unchanged) return { status: 'unknown', outcome: 'input-drift' } as const;
  if (!value.complete) return { status: 'unknown', outcome: 'evidence-incomplete' } as const;
  if (value.reason !== 'exit') return { status: 'unknown', outcome: value.reason } as const;
  const output = value.stdout + value.stderr;
  if (!output.includes('Checking formatting...'))
    return { status: 'unknown', outcome: 'evidence-incomplete' } as const;
  if (value.exitCode === 0 && value.stdout.includes('All matched files use Prettier code style!'))
    return { status: 'passed', outcome: 'format-clean' } as const;
  if (
    value.exitCode === 1 &&
    /\[warn\] src[\\/]main\.ts/.test(output) &&
    output.includes('Code style issues found')
  )
    return { status: 'failed', outcome: 'format-difference' } as const;
  if (value.exitCode === 2) return { status: 'failed', outcome: 'formatter-error' } as const;
  return { status: 'unknown', outcome: 'unexpected-formatter-result' } as const;
}
