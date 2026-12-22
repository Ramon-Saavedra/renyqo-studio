const fs = require('node:fs'),
  path = require('node:path'),
  { spawn } = require('node:child_process');
const [directory, mode, role = 'child'] = process.argv.slice(2);
const timer = setInterval(() => {}, 1000);
if (role === 'child') {
  const child = spawn(process.execPath, [__filename, directory, mode, 'grandchild'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  const metadata = {
    child: process.pid,
    grandchild: child.pid,
    argv: process.argv.slice(5),
    node: process.version,
    nodeOptions: process.env.NODE_OPTIONS ?? null,
  };
  fs.writeFileSync(path.join(directory, 'ready.tmp'), JSON.stringify(metadata));
  fs.renameSync(path.join(directory, 'ready.tmp'), path.join(directory, 'ready.json'));
  child.on('exit', () => process.exit(0));
}
if (mode === 'graceful') {
  const stop = () => {
    if (fs.existsSync(path.join(directory, 'cancel'))) {
      watcher.close();
      clearInterval(timer);
      if (role === 'grandchild') process.exit(0);
    }
  };
  const watcher = fs.watch(directory, stop);
  stop();
}
