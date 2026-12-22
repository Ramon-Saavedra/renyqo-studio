const fs = require('node:fs'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
(async () => {
  const [buildRoot, directory, helper, fixture] = process.argv.slice(2);
  const { FixtureRuntime } = await import(
    pathToFileURL(path.join(buildRoot, 'packages/platform-node/dist/index.js'))
  );
  let announced = false;
  const runtime = await FixtureRuntime.open({
    directory,
    node: process.execPath,
    helperManifest: helper,
    fixture,
    installationId: 'crash-installation',
    migrations: path.join(buildRoot, 'migrations'),
    metrics: () => ({
      availableMemory: 10 * 1024 ** 3,
      freeDisk: 200 * 1024 ** 3,
      diskCapacity: 1000 * 1024 ** 3,
      cpuBusy: 0.1,
    }),
    onOutput: (runId, channel, text) => {
      if (!announced && text.includes('fixture-root')) {
        announced = true;
        const row = runtime.store.db
          .prepare("SELECT identity_json FROM managed_resources WHERE run_id=? AND kind='scratch'")
          .get(runId);
        const scratch = JSON.parse(row.identity_json).directory;
        const tree = JSON.parse(fs.readFileSync(path.join(scratch, 'tree.json'), 'utf8'));
        fs.writeFileSync(
          path.join(directory, 'worker-ready.part'),
          JSON.stringify({ runId, tree }),
        );
        fs.renameSync(
          path.join(directory, 'worker-ready.part'),
          path.join(directory, 'worker-ready.json'),
        );
      }
    },
  });
  runtime.registerHuman('human');
  const plan = runtime.seal('human', 'hold'),
    approval = runtime.store.approve('human', plan.id, plan.digest),
    run = runtime.store.enqueue('human', plan.id, plan.digest, approval, 'crash');
  await runtime.run(run.id, 30000);
  await runtime.close();
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
