import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { superviseFixture } from '../../packages/platform-node/src/supervisor.js';

it('G12 shared native E0 launch excludes unsafe overrides and credentials from the child process', async () => {
  const directory = fs.mkdtempSync(path.join(process.env.STUDIO_TEST_TMP!, 'environment-'));
  const fixture = path.join(directory, 'fixture.cjs');
  const keys = [
    'NODE_OPTIONS',
    'NODE_PATH',
    'DATABASE_URL',
    'GITHUB_ACTIONS',
    'STUDIO_SECRET_SENTINEL',
    'CACHE_DIR',
  ];
  fs.writeFileSync(
    fixture,
    `process.stdout.write(JSON.stringify({keys:${JSON.stringify(keys)}.filter(key=>process.env[key]!==undefined),path:process.env.PATH,noColor:process.env.NO_COLOR}));`,
  );
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  let output = '';
  try {
    for (const key of keys) process.env[key] = 'fixture-only-unsafe-override';
    process.env.NODE_OPTIONS = '--require C:\\must-not-execute.cjs';
    const job = superviseFixture({
      node: process.execPath,
      helperManifest: process.env.STUDIO_JOB_MANIFEST!,
      directory,
      fixture,
      expectedFixtureSha256: createHash('sha256').update(fs.readFileSync(fixture)).digest('hex'),
      scenario: 'success',
      epoch: 'fixture-epoch',
      deadlineMs: 5000,
      identified: () => {},
      output: (channel, text) => {
        if (channel === 'out') output += text;
      },
    });
    const result = await job.done;
    expect(result.exitCode).toBe(0);
    expect(result.treeEmpty).toBe(true);
    expect(result.streamsClosed).toBe(true);
    expect(JSON.parse(output)).toEqual({
      keys: [],
      path: path.dirname(process.execPath),
      noColor: '1',
    });
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});
