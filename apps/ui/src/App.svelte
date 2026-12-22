<script lang="ts">
  import { onMount } from 'svelte';
  import type { FixturePlan as Plan } from '@studio/contracts';
  import { createHttpClient } from './api/http.js';
  import { bootstrapFromHash, loadSession, logout } from './api/session.js';
  import { connectRunStream } from './api/run-stream.js';
  import {
    appendOutput,
    authorizeAndRun,
    cancelRun,
    inspectPlan,
    loadRunSnapshot,
    type RunSnapshotView,
  } from './controllers/execution.js';

  let authenticated = $state(false);
  let csrf = $state('');
  let error = $state('');
  let busy = $state(false);
  let plan = $state<Plan | null>(null);
  let run = $state<RunSnapshotView | null>(null);
  let output = $state('');
  let scenario = $state('success');
  let approved = $state(false);
  let streamState = $state('Disconnected');
  let controller: AbortController | undefined;

  const terminal = new Set(['passed', 'failed', 'canceled', 'interrupted', 'blocked', 'unknown']);

  const client = createHttpClient(
    () => csrf,
    () => {
      authenticated = false;
    },
  );

  async function action(work: () => Promise<void>) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      await work();
    } catch (caught) {
      error = caught instanceof Error ? caught.message : 'REQUEST_FAILED';
    } finally {
      busy = false;
    }
  }

  async function refreshSnapshot(id: string) {
    const loaded = await loadRunSnapshot(client, id);
    run = loaded.run;
    output = loaded.output;
  }

  async function startStream(id: string) {
    controller?.abort();
    const owned = new AbortController();
    controller = owned;
    await connectRunStream(id, owned.signal, {
      getRun: () => run,
      setRun: (value) => {
        run = value;
      },
      appendOutput: (text) => {
        output = appendOutput(output, text);
      },
      setStreamState: (value) => {
        streamState = value;
      },
      setError: (message) => {
        error = message;
      },
      clearError: () => {
        error = '';
      },
      isAuthenticated: () => authenticated,
      onUnauthorized: () => {
        authenticated = false;
      },
      terminal,
      loadSnapshot: refreshSnapshot,
      refreshRun: (runId) => client.request<RunSnapshotView>('/runs/' + runId),
    });
  }

  async function inspect() {
    await action(async () => {
      plan = await inspectPlan(client, scenario);
      approved = false;
    });
  }

  async function execute() {
    await action(async () => {
      if (!plan || !approved) throw Error('HUMAN_APPROVAL_REQUIRED');
      const created = await authorizeAndRun(client, plan);
      run = created;
      output = '';
      approved = false;
      await refreshSnapshot(run.id);
      if (!terminal.has(run.status)) void startStream(run.id);
    });
  }

  async function cancel() {
    await action(async () => {
      if (run) run = await cancelRun(client, run.id);
    });
  }

  onMount(() => {
    void action(async () => {
      const hash = location.hash.slice(1);
      history.replaceState(null, '', location.pathname);
      if (new URLSearchParams(hash).get('bootstrap')) {
        const value = await bootstrapFromHash(client, hash);
        csrf = value.csrf;
        authenticated = true;
      } else {
        const value = await loadSession(client);
        csrf = value.csrf;
        authenticated = true;
      }
    });
    return () => {
      controller?.abort();
    };
  });
</script>

<svelte:head><title>Renyqo Studio — Local fixture</title></svelte:head>
<main>
  <h1>Renyqo Studio</h1>
  <p>Controlled local fixture · S1.1</p>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if !authenticated}<p>
      Session not authenticated. Open the private runner launch link. The link expires after one
      minute and can be used once.
    </p>
  {:else}
    <p>Authenticated human session</p>
    <button
      disabled={busy}
      onclick={() =>
        action(async () => {
          await logout(client);
          authenticated = false;
          controller?.abort();
        })}
    >
      Sign out
    </button>
    <section aria-labelledby="plan-heading">
      <h2 id="plan-heading">1. Inspect plan</h2>
      <label>
        Scenario <select
          bind:value={scenario}
          disabled={busy || (!!run && !terminal.has(run.status))}
        >
          <option value="success">Deterministic success</option><option value="failure">
            Nonzero exit
          </option><option value="hold">Cancelable execution</option><option value="secret">
            Output redaction
          </option><option value="no-evidence">Incomplete evidence</option>
        </select>
      </label>
      <button disabled={busy || (!!run && !terminal.has(run.status))} onclick={inspect}>
        Inspect plan
      </button>
      {#if plan}<dl>
          <dt>Check</dt>
          <dd>{plan.checkId}</dd>
          <dt>Scenario</dt>
          <dd>{plan.scenario}</dd>
          <dt>Plan digest</dt>
          <dd class="digest">{plan.digest}</dd>
          <dt>Expires</dt>
          <dd>{plan.expiresAt}</dd>
        </dl>
        <label>
          <input type="checkbox" bind:checked={approved} disabled={busy} /> I explicitly authorize this
          plan and its isolated fixture
        </label>
        <button
          disabled={busy || !approved || (!!run && !terminal.has(run.status))}
          onclick={execute}
        >
          Authorize and run
        </button>{/if}
    </section>
    {#if run}<section aria-labelledby="run-heading">
        <h2 id="run-heading">2. Actual execution</h2>
        <p role="status">
          State: <strong data-testid="run-status">{run.status}</strong> · Cleanup: {run.cleanupStatus}
        </p>
        <p>{streamState}</p>
        {#if run.blocked}<p role="alert">
            Admission blocked: {run.blocked}. Cancel this request before creating another.
          </p>{/if}
        <button disabled={busy || terminal.has(run.status)} onclick={cancel}>
          Cancel execution
        </button>
        <h3>Redacted output (bounded view)</h3>
        <pre aria-label="Actual output">{output}</pre>
        <h3>Persisted result</h3>
        <pre aria-label="Persisted result">{JSON.stringify(run.result, null, 2)}</pre>
      </section>{/if}
  {/if}
</main>
