import { it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { HelperFrames } from '../../packages/platform-node/src/output.js';
const temporary = process.env.STUDIO_TEST_TMP,
  helper = process.env.STUDIO_JOB_MANIFEST;
if (!temporary || !helper) throw Error('Private fixture configuration required');
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
};
it('G11 REL-04 helper crash kills its owned descendants and preserves a foreign sentinel', async () => {
  const manifest = JSON.parse(fs.readFileSync(helper!, 'utf8')),
    directory = fs.mkdtempSync(path.join(temporary!, 'helper-crash-')),
    fixture = path.join(directory, 'fixture.cjs');
  fs.copyFileSync('packages/platform-node/src/execution-fixture.cjs', fixture);
  let watcher: fs.FSWatcher, timer: ReturnType<typeof setTimeout>;
  const ready = new Promise<{ root: number; descendant: number }>((resolve, reject) => {
    const check = () => {
      const file = path.join(directory, 'tree.json');
      if (fs.existsSync(file)) resolve(JSON.parse(fs.readFileSync(file, 'utf8')));
    };
    watcher = fs.watch(directory, check);
    timer = setTimeout(() => reject(Error('private fixture readiness timeout')), 5000);
    check();
  });
  const sentinel = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
      stdio: 'ignore',
      windowsHide: true,
    }),
    sentinelClose = once(sentinel, 'close');
  const host = spawn(
      manifest.artifact,
      [
        process.execPath,
        fixture,
        directory,
        'stream',
        'hold',
        createHash('sha256').update(fs.readFileSync(fixture)).digest('hex'),
      ],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false },
    ),
    hostClose = once(host, 'close');
  host.stderr.resume();
  const frames = new HelperFrames((line) => {
    if (line.startsWith('assigned:')) host.stdin.write('resume\n');
  });
  host.stdout.on('data', (chunk) => {
    try {
      frames.push(chunk);
    } catch {
      host.stdin.end();
    }
  });
  try {
    const tree = await ready;
    watcher!.close();
    clearTimeout(timer!);
    expect(alive(tree.root)).toBe(true);
    expect(alive(tree.descendant)).toBe(true);
    host.kill();
    await hostClose;
    const end = Date.now() + 3000;
    while ((alive(tree.root) || alive(tree.descendant)) && Date.now() < end)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(alive(tree.root)).toBe(false);
    expect(alive(tree.descendant)).toBe(false);
    expect(alive(sentinel.pid!)).toBe(true);
  } finally {
    watcher!.close();
    clearTimeout(timer!);
    if (host.exitCode === null && host.signalCode === null) {
      host.stdin.end();
      await hostClose;
    }
    sentinel.kill();
    await sentinelClose;
  }
}, 15000);
