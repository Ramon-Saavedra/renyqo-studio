# Engineering standards

All future Studio implementation work must follow these standards.

- Use English for identifiers, comments, technical documentation, internal errors, diagnostics, logs, CLI output, test descriptions and the internal engineering UI. Preserve intentional localization resources, user-provided data, language-specific test fixtures and existing public contract identifiers. Update exact UI test expectations with label changes. Historical evidence and applied migration bytes are immutable.
- Keep contracts versioned and closed. Keep authorization, ownership, leases and state/event transitions in the single SQLite writer. Read helpers share that connection; they never create a second writer or commit independently.
- Mandatory quality gates fail closed on missing configuration, dependencies, checkers, execution errors or warnings. JavaScript lint covers every handwritten JS/MJS/CJS input and enables undefined-variable detection. TypeScript, semantic Svelte and architecture checks remain separate required checks; do not add unsupported TypeScript ESLint integration.
- Native checks are conservative, read-only encoding/whitespace/readability checks. C# compilation and lifecycle tests establish semantic correctness. Do not treat punctuation or semicolon counts as a parser. No formatting writes occur in build or validation commands.
- Use the protected launcher, approved private Node/pnpm and private store. Callers cannot inject internal test controls. The verified incompatible Node fixture exists only for a negative runtime test; it is never a Studio execution tool.
- Use isolated test fixtures, preserve assertions, exercise actual HTTP/stream/process boundaries and record original logs and fingerprints. Reuse evidence only when its inputs and relevant conditions are identical. Freeze sources before the final checkpoint and do not claim that a PASS survives later edits.
- Preserve the approved M-04, M-05, M-06 and M-08 deferrals. Do not add product features, persistence semantics, migrations or future-phase abstractions during a maintainability change.
- Run semantic Svelte checks against private copies of both application inputs and Svelte itself. The TS7 checker rewrites ambient declarations; never junction its writable Svelte declarations to installed dependencies. Verify installed package fingerprints after checking.
- Keep build outputs, databases, temporary reports and provenance outside the checkout. Preserve third-party license notices. Publication is controlled by the repository owner.
