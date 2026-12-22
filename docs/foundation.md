# Foundation

Private ESM workspace. Contracts own runtime schemas; engine owns pure transition rules; platform-node owns the SQLite writer and OS integration; the runner exposes the loopback fixture API and static UI; the UI is a composition shell over HTTP, session and SSE clients.

Runtime data belongs under the canonical user `LOCALAPPDATA\RenyqoStudio` root with user/SYSTEM ACLs. Tool provisioning is an explicit human-authorized action; doctor never installs or repairs dependencies. Native pnpm 12.30.1 is separate from Node 22.24.0.

## Quality gate (mandatory before publication)

1. `node scripts/studio.mjs quality:check` — formatting (read-only), ESLint on handwritten JavaScript, native style, package boundaries.
2. `node scripts/studio.mjs typecheck` and `node scripts/studio.mjs check:ui` — TypeScript 7 strict and semantic Svelte validation.
3. `node scripts/studio.mjs verify:migrations` — applied migration bytes and manifest checksums.
4. Full regression checkpoint G11 (unit, store, Windows, browser, build).

Formatting writes are explicit via `node scripts/studio.mjs format` only. Build and test commands never rewrite sources.

Svelte semantic validation uses `svelte-check` with the pinned content mapper. TypeScript alone does not validate Svelte components. Legacy C# helper rebuilds require per-artifact provenance and do not guarantee byte-identical output.
