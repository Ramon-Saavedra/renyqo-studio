import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const manifest = JSON.parse(fs.readFileSync(process.env.STUDIO_JOB_MANIFEST, 'utf8'));
const digest = (file) =>
  createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
assert.equal(digest(manifest.artifact), manifest.artifactSha256);
assert.equal(digest('native/windows-job-host/JobHost.cs'), manifest.sourceSha256);
const temporary = process.env.STUDIO_TEST_TMP;
if (!temporary || !path.isAbsolute(temporary) || !temporary.includes('RenyqoStudio'))
  throw Error('Private tmp required');
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
};
function marker(directory) {
  let watcher, timer;
  const promise = new Promise((resolve, reject) => {
    const check = () => {
      const file = path.join(directory, 'ready.json');
      if (fs.existsSync(file)) resolve(JSON.parse(fs.readFileSync(file, 'utf8')));
    };
    watcher = fs.watch(directory, check);
    timer = setTimeout(() => reject(Error('Fixture readiness timeout')), 4000);
    check();
  });
  return {
    promise,
    close() {
      watcher.close();
      clearTimeout(timer);
    },
  };
}
for (const mode of ['graceful', 'ignore', 'eof', 'crash', 'oversized', 'silence'])
  test('G10 helper containment ' + mode, { timeout: 15000 }, async () => {
    const directory = fs.mkdtempSync(path.join(temporary, 'job-'));
    fs.writeFileSync(
      path.join(directory, 'owner.json'),
      JSON.stringify({ purpose: 'studio-G10', createdAt: new Date().toISOString() }),
    );
    const fixture = path.join(directory, 'fixture.cjs');
    fs.copyFileSync('tests/fixtures/job-tree.cjs', fixture);
    const sentinel = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const sentinelExit = once(sentinel, 'exit');
    const ready = marker(directory);
    const tricky = [
      'space value',
      'quote"value',
      'trailing\\',
      '& echo NEVER',
      '%PATH%',
      'á日本語',
    ];
    const host = spawn(
      manifest.artifact,
      [
        process.execPath,
        fixture,
        directory,
        mode === 'graceful' ? 'graceful' : 'ignore',
        'child',
        ...tricky,
      ],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, NODE_OPTIONS: '--definitely-denied-option' },
      },
    );
    const hostExit = once(host, 'exit');
    let output = '',
      errors = '';
    host.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.length > 4096) host.stdin.end();
    });
    host.stderr.on('data', (chunk) => {
      errors += chunk;
      if (errors.length > 4096) host.stdin.end();
    });
    let ids;
    try {
      ids = await ready.promise;
      ready.close();
      assert.deepEqual(ids.argv, tricky);
      assert.equal(ids.node, 'v22.24.0');
      assert.equal(ids.nodeOptions, null);
      assert.ok(alive(ids.child) && alive(ids.grandchild));
      if (mode === 'crash') host.kill();
      else if (mode === 'eof') host.stdin.end();
      else if (mode === 'oversized') host.stdin.write('x'.repeat(32) + '\n');
      else if (mode !== 'silence') host.stdin.write('cancel\n');
      const [code] = await hostExit;
      assert.match(
        output,
        /assigned:pid=[0-9]+,creation=[0-9]+,member=True,jobHandleInherited=False/,
      );
      if (mode === 'silence') assert.equal(code, 124);
      if (mode === 'graceful') {
        assert.equal(code, 0, errors);
        assert.match(output, /forced=False,active=0/);
      }
      if (mode === 'ignore') {
        assert.equal(code, 0, errors);
        assert.match(output, /forced=True,active=0/);
      }
      const deadline = Date.now() + 2000;
      while ((alive(ids.child) || alive(ids.grandchild)) && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 20));
      assert.equal(alive(ids.child), false);
      assert.equal(alive(ids.grandchild), false);
      assert.ok(alive(sentinel.pid));
    } finally {
      ready.close();
      if (host.exitCode === null && host.signalCode === null) {
        host.stdin.end();
        await hostExit;
      }
      sentinel.kill();
      await sentinelExit;
    }
  });

test('G10 helper rejects a shell before process creation', async () => {
  const host = spawn(
    manifest.artifact,
    ['C:/Windows/System32/cmd.exe', 'invalid', 'invalid', 'ignore'],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
  );
  let error = '';
  host.stderr.on('data', (chunk) => {
    error += chunk;
  });
  const [code] = await once(host, 'exit');
  assert.equal(code, 1);
  assert.match(error, /Runtime denied/);
});
