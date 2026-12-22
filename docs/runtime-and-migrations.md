# Runtime and migration boundaries

Use the explicitly provisioned private Node and pnpm. The `pnpm-workspace.yaml` policy fixes the dedicated Studio store (JSON representation parsed by `scripts/store-policy.mjs`; do not reformat as YAML). pnpm 12 ignores operational settings in npmrc. `pmOnFail`/`runtimeOnFail`/`verifyDepsBeforeRun` use `error`, and install scripts/hooks and the global virtual store are disabled. The canonical launcher rejects conflicting environment input before dependency operations and verifies pnpm effective configuration with fixed CLI boundaries. Validations execute directly through the pinned Node rather than `pnpm run`/`exec`. The bootstrap verifies the approved executable digests, actual versions, ACLs and frozen-install lock attestation before loading the runner. Run `node scripts/studio.mjs install` for an explicit frozen install, then `node scripts/studio.mjs doctor`. Doctor is read-only and starts no server.

## S1.1 fixture API

`node scripts/studio.mjs serve` starts the loopback runner with session bootstrap, sealed plans, human approvals, runs, bounded SSE replay, and static UI assets. Plan ownership is **in-memory and session-bound**: after restart or a new bootstrap principal, stale plans cannot be approved (fail-closed). SSE cursors accept `Last-Event-ID` with precedence over `?after=`; the UI uses `?after=` with fetch streaming.

## Migrations

**M01** creates the foundation schema (plans, approvals, runs, events, resources). **M02** extends state with cleanup and acceptance fields guarded by SQLite CHECK constraints. The migration manifest pins SHA-256 for every applied file; `verify:migrations` rejects drift.

Before migrating populated state, obtain an exclusive quiescent instance and reserve disk for a consistent backup. Verify backup integrity and restore into a new private destination; never overwrite the sole original or modify historical migration bytes. Studio never uses Renyqo product databases.

All retained G10/G11 databases, helper binaries, provenance and fixture markers remain in private runtime storage. TypeScript is compiled in a private source mirror under `artifacts/builds`, with explicit dependency links recorded in its manifest. Compiler output, incremental state and runtime evidence remain outside Git.
