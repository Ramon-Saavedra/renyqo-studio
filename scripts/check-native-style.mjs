/** Read-only whitespace/encoding/readability policy, not a C#/PowerShell correctness parser. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function checkNativeStyle(root) {
  const required = [
    'native/windows-job-host/JobHost.cs',
    'native/windows-job-host/build.ps1',
    'scripts/check-acl.ps1',
    'scripts/provision-tools.ps1',
  ];
  for (const name of required)
    if (!fs.statSync(path.join(root, name)).isFile())
      throw Error('Required native input missing: ' + name);
  const files = [];
  function walk(relative) {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      if (entry.isSymbolicLink()) throw Error('Linked native input denied: ' + child);
      if (entry.isDirectory()) walk(child);
      else if (/\.(?:cs|ps1)$/.test(entry.name)) files.push(child);
    }
  }
  walk('native');
  walk('scripts');
  for (const name of files.sort()) {
    const raw = fs.readFileSync(path.join(root, name));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    if (raw.subarray(0, 3).equals(Buffer.from([239, 187, 191])))
      throw Error('UTF-8 BOM forbidden: ' + name);
    if (text.includes('\r') || !text.endsWith('\n'))
      throw Error('LF and final newline required: ' + name);
    for (const [index, line] of text.split('\n').entries()) {
      if (/\t|[ \t]+$/.test(line)) throw Error(`Whitespace violation ${name}:${index + 1}`);
      if (line.length > 160) throw Error(`Native line exceeds 160 columns ${name}:${index + 1}`);
    }
  }
  console.log(JSON.stringify({ gate: 'native-style', files, result: 'PASS' }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) throw Error('Native style accepts no arguments');
  checkNativeStyle(fileURLToPath(new URL('../', import.meta.url)));
}
