import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { HelperFrames } from '../../packages/platform-node/src/output.js';
import { superviseFixture } from '../../packages/platform-node/src/supervisor.js';
import { sustainedMemoryPressure } from '../../packages/engine/src/index.js';
import {
  FixturePlanRequest,
  FixtureRunRequest,
  parse,
} from '../../packages/contracts/src/index.js';
const temporary = process.env.STUDIO_TEST_TMP,
  helper = process.env.STUDIO_JOB_MANIFEST;
if (!temporary || !helper) throw Error('Private fixture configuration required');
it('G11 malformed/oversized protocol input is rejected with bounded pending data', () => {
  const frames = new HelperFrames(() => {});
  expect(() => frames.push(Buffer.alloc(9000, 120))).toThrow('Helper frame limit');
  const incomplete = new HelperFrames(() => {});
  incomplete.push(Buffer.from('partial'));
  expect(() => incomplete.finish()).toThrow('Incomplete helper protocol');
});
it('G11 strict versioned execution contracts reject unknown capabilities', () => {
  expect(parse(FixturePlanRequest, { schemaVersion: 1, scenario: 'success' })).toEqual({
    schemaVersion: 1,
    scenario: 'success',
  });
  for (const body of [
    { scenario: 'success' },
    { schemaVersion: 2, scenario: 'success' },
    { schemaVersion: 1, scenario: 'shell' },
    { schemaVersion: 1, scenario: 'success', executable: 'cmd.exe' },
  ])
    expect(() => parse(FixturePlanRequest, body)).toThrow();
  expect(() =>
    parse(FixtureRunRequest, {
      schemaVersion: 1,
      planId: 'p',
      planDigest: 'a'.repeat(64),
      approvalId: 'approval',
      kind: 'human',
    }),
  ).toThrow();
});
it('G11 hard memory pressure requires ten sustained seconds and resets on recovery', () => {
  const state = { lowSince: null as number | null };
  expect(sustainedMemoryPressure(state, 2 * 1024 ** 3, 0)).toBe(false);
  expect(sustainedMemoryPressure(state, 2 * 1024 ** 3, 5000)).toBe(false);
  expect(sustainedMemoryPressure(state, 2 * 1024 ** 3, 10000)).toBe(true);
  expect(sustainedMemoryPressure(state, 5 * 1024 ** 3, 11000)).toBe(false);
  expect(state.lowSince).toBe(null);
});
it('G11 native process quota contains a hostile private spawn fixture', async () => {
  const directory = fs.mkdtempSync(path.join(temporary!, 'process-limit-')),
    fixture = path.join(directory, 'fixture.cjs');
  fs.writeFileSync(
    fixture,
    `const {spawn}=require('node:child_process');for(let i=0;i<12;i++){try{const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});child.on('error',e=>console.log('denied '+e.code));}catch(e){console.log('denied '+e.code);}}console.log('spawned');setInterval(()=>{},1000);`,
  );
  const job = superviseFixture({
    node: process.execPath,
    helperManifest: helper!,
    directory,
    fixture,
    scenario: 'ignore',
    epoch: 'test-epoch',
    deadlineMs: 500,
    identified: () => {},
    output: () => {},
  });
  const result = await job.done;
  fs.writeFileSync(path.join(directory, 'resource-diagnostic.json'), JSON.stringify(result));
  expect(result.treeEmpty).toBe(true);
  expect(result.streamsClosed).toBe(true);
  expect(result.resources?.maxActiveProcesses).toBe(4);
  expect(result.resources?.processLimitHits).toBeGreaterThan(0);
  expect(result.resources?.peakJobBytes).toBeGreaterThan(0);
  expect(result.resources!.peakJobBytes).toBeLessThanOrEqual(512 * 1024 ** 2);
}, 10000);
it('G11 rejects prefix traversal and junction fixture paths before launch', async () => {
  const directory = fs.mkdtempSync(path.join(temporary!, 'path-')),
    target = fs.mkdtempSync(path.join(temporary!, 'target-')),
    linked = path.join(directory, 'linked');
  fs.symlinkSync(target, linked, 'junction');
  fs.writeFileSync(path.join(target, 'fixture.cjs'), 'process.exit(0)');
  expect(() =>
    superviseFixture({
      node: process.execPath,
      helperManifest: helper!,
      directory: linked,
      fixture: path.join(linked, 'fixture.cjs'),
      scenario: 'success',
      epoch: 'test-epoch',
      deadlineMs: 500,
      identified: () => {},
      output: () => {},
    }),
  ).toThrow('Linked process path');
  expect(() =>
    superviseFixture({
      node: process.execPath,
      helperManifest: helper!,
      directory,
      fixture: path.join(directory, '../fixture.cjs'),
      scenario: 'success',
      epoch: 'test-epoch',
      deadlineMs: 500,
      identified: () => {},
      output: () => {},
    }),
  ).toThrow('Fixed fixture path');
});
