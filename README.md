# Renyqo Studio

Local Windows controlled fixture execution. Node 22.24.0, pnpm 12.30.1 and TypeScript 7.1.2 are fixed. Every package is private ESM. The provisional UI and loopback API execute only the fixed private fixture; product repository adapters remain disabled.

## Private tools

Preview scripts/provision-tools.ps1 with Windows PowerShell. Provisioning requires the human to invoke it with -Authorize. It verifies the official Node checksum and npm registry integrity before installing with user/SYSTEM ACLs. Existing destinations are never overwritten. Nothing modifies global PATH or global tools.

From the repository, using the private runtime and canonical LOCALAPPDATA:

- node scripts/studio.mjs install: explicit frozen installation, ignored lifecycle scripts, dedicated store and lock attestation.
- node scripts/studio.mjs doctor: read-only tools, integrity, ownership, schema manifest and disk diagnostics.
- node scripts/studio.mjs typecheck; node scripts/studio.mjs check:boundaries; node scripts/studio.mjs verify:migrations.
- node scripts/studio.mjs test:unit: contract and database checks; the launcher derives private fixture controls internally.
- node scripts/studio.mjs build: TypeScript in a private source mirror and helper compilation, with provenance outside Git.
- node scripts/studio.mjs test:windows: isolated containment fixtures; the launcher verifies and selects the freshly built private helper manifest.

Use node scripts/studio.mjs serve after a complete private build. Open the private one-use bootstrap link locally within 60 seconds; it must not be captured in logs or shared. The token is removed from the URL fragment before exchange. Closing the tab leaves the runner active; Ctrl+C or stdin EOF requests coordinated shutdown. Use node scripts/studio.mjs test:browser for production UI acceptance with the existing Edge and a private temporary profile.

TypeScript, semantic svelte-check with its TypeScript 7 mapper, and the Vite production build run under the guarded build/typecheck entry points. Output remains under the private build root. See docs/execution-core.md, docs/runtime-and-migrations.md and native/windows-job-host/protocol.md.

Legacy C# compilation supports functional reconstruction from fixed inputs and per-artifact digests; it does not promise byte-identical builds.

Use the absolute private Node 22.24.0 executable for every supported command. Raw pnpm run/exec, alternative managers and forwarded CLI arguments are not supported launch paths. The canonical launcher rejects package-manager/configuration environment overrides before invoking tools, verifies effective configuration and uses direct Node entry points for validation. Provisioning only downloads checksum-verified distributions and never invokes a dependency installer. Run node scripts/studio.mjs test:store for the isolated store regression suite.

By: Ramon Saavedra

Engineering contributions must follow [the engineering standards](docs/engineering-standards.md), including mandatory English technical content and fail-closed read-only quality checks.
