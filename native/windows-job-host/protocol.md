# Windows Job host protocol v2

Internal local fixture capability only. The caller verifies the exact helper artifact digest and sealed fixture context. Arguments are the fixed private Node, a private fixture.cjs, its private directory, stream, and an allowlisted scenario. No browser/client executable, cwd, environment map or shell fragment is accepted.

The helper creates an unnamed non-inheritable Job with kill-on-close, a four-active-process limit and 512 MiB committed Job memory limit. JOB_LIST assigns a suspended root atomically. Membership and FILETIME identity are checked. The assigned frame precedes execution; stream mode requires a resume acknowledgment after ownership commits. Cancellation before acknowledgment terminates the suspended Job without executing fixture code.

Only child stdin/stdout/stderr pipe handles are explicitly inherited. Parent pipe ends and Job ownership are non-inheritable. Environment is limited to SystemRoot, private TEMP/TMP and private Node PATH. Root/descendant exit is observed through the Job completion port. Root exit alone is insufficient.

Frames are ASCII newline-delimited. assigned contains PID, creation FILETIME and verified membership. ready follows resume. stream:out:<base64> and stream:err:<base64> encode at most 4096 bytes each. finished records Job active count, root exit, termination reason, drain status, committed-memory peak, CPU ticks, lifetime process count, active-process limit and quota notifications. CPU counters use 100 ns units. Lifetime process count includes failed limit associations and must not be interpreted as simultaneous executing processes.

Control lines are bounded to 16 characters. cancel is sent once through the private control pipe; in stream mode it forwards a bounded stdin message to the controlled fixture. After 1500 ms the helper terminates only its Job if needed. EOF/protocol failure also terminates that Job. The stream-mode independent deadline is 45 seconds; the parent fixture deadline is at most 30 seconds. Legacy graceful/ignore fixture modes retain their 10-second bound and marker protocol for preserved foundation tests. No production adapter uses that marker.

Helper readers hold one 4 KiB buffer per channel. Console serialization and finite kernel pipes bound backpressure; the parent continuously drains frames, redacts before writing, applies one combined 64 MiB log quota and records incomplete evidence. No PID-only termination is used.

The --lease subcommand holds a fixed runtime.lease file under private state/tmp through a FileShare.None handle until stdin EOF. An occupied lease is refused. Process death releases the OS handle; neither age nor a persisted PID authorizes reclaim or termination.

C# 5 Framework64 builds retain source/compiler/reference/flag/runtime and artifact digests outside Git. Byte-identical legacy output is not guaranteed. Full API/SSE/browser acceptance remains gated by G11.

Stream launch also requires the sealed fixture SHA-256 as a control argument. It is not forwarded to the Node fixture. The helper pins the executable, copied fixture and approved private directory ancestors through non-inheritable handles; it verifies final paths and identities by handle, denies reparses/hardlinks, and hashes the pinned fixture before creating a process. File pins deny writes/deletion, and directory pins deny namespace substitution until verified shutdown. Lease directory and file identities receive the same handle checks. No directory outside the approved private root is pinned.

## Fixed Backend format capability

Protocol 2 additionally accepts node, CLI, private scratch, format, approved Backend root, private input manifest, SHA-256. The CLI must be node_modules/prettier/bin/prettier.cjs; child argv is always CLI --check src/main.ts, with Backend cwd and E0 environment. The manifest header backend-format-v1 precedes base64-path/tab/SHA-256 entries. Every input is pinned read-only with canonical handle identity and verified bytes, including Node, CLI, target, JSON config and lockfile. Only the approved Backend root or a named private be-format-repository- fixture is supported. Input handles are never inherited. The transport, durable identity acknowledgement and output frames are unchanged. Format mode uses a 30 second cancellation escalation window and a 160 second independent helper watchdog; its supervisor execution deadline is exactly 120 seconds.

Format policy 2 adds only the internally derived CACHE_DIR=attempt directory to E0. No caller value is inherited. Prettier cache remains disabled; default lookup is confined to the fresh private namespace, and its absence is verified. Public executable, argv, cwd, transport, limits and authorization are unchanged. Existing Backend default caches, when present in the input manifest, receive the same read-only/no-delete handle protection as every other protected input.

The Prettier bootstrap also calls Node enableCompileCache. Format policy 2 derives NODE_DISABLE_COMPILE_CACHE=1 in the native environment; the approved Node22.24.0 API confirms the disabled status. No inherited Node cache settings reach the child. Acceptance requires no unplanned scratch entries, covering both Prettier result caches and Node compilation caches. Existing cache sentinels and no-write/no-delete handles are validated with the actual formatter.
