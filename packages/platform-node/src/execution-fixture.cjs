const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const [directory, , scenario, role = 'root'] = process.argv.slice(2);
const result = () => {
  if (scenario !== 'no-evidence') {
    fs.writeFileSync(
      path.join(directory, 'result.part'),
      JSON.stringify({ schemaVersion: 1, scenario, value: 42, checkId: 'studio.fixture' }),
    );
    fs.renameSync(path.join(directory, 'result.part'), path.join(directory, 'result.json'));
  }
};
if (role === 'root') {
  const child = spawn(process.execPath, [__filename, directory, 'stream', scenario, 'descendant'], {
    stdio: ['pipe', 'inherit', 'inherit'],
    windowsHide: true,
  });
  fs.writeFileSync(
    path.join(directory, 'tree.part'),
    JSON.stringify({ root: process.pid, descendant: child.pid }),
  );
  fs.renameSync(path.join(directory, 'tree.part'), path.join(directory, 'tree.json'));
  if (scenario === 'hold')
    process.stdin.on('data', (chunk) => {
      if (chunk.toString().includes('cancel')) child.stdin.end('cancel\n');
    });
  child.once('exit', () => {
    if (['success', 'failure', 'no-evidence', 'secret'].includes(scenario)) {
      result();
      console.log('fixture-complete');
      process.exit(scenario === 'failure' ? 7 : 0);
    } else process.exit(0);
  });
}
console.log('fixture-' + role + ' ' + scenario);
if (scenario === 'secret') {
  console.log('<img src=x onerror=alert(1)><svg onload=alert(2)></svg>');
  process.stdout.write('Authorization: Bea');
  setImmediate(() => {
    process.stdout.write('rer fixture-secret-123456789\n');
    process.stderr.write('postgres://fixture:password@localhost/private\n');
  });
}
if (['success', 'failure', 'no-evidence', 'secret'].includes(scenario)) {
  if (role === 'descendant') setTimeout(() => process.exit(0), 25);
} else {
  const keepAlive = setInterval(() => {}, 1000);
  if (scenario === 'hold') {
    if (role === 'descendant')
      process.stdin.on('data', (chunk) => {
        if (chunk.toString().includes('cancel')) {
          clearInterval(keepAlive);
          process.exit(0);
        }
      });
  }
  if (scenario === 'flood') {
    const chunk = Buffer.alloc(4096, 120);
    function pump() {
      if (process.stdout.write(chunk) && process.stderr.write(chunk)) setImmediate(pump);
      else process.stdout.once('drain', pump);
    }
    pump();
  }
}
