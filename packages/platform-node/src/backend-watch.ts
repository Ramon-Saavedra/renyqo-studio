import fs from 'node:fs';
import path from 'node:path';

const configuration =
  /^(?:\.prettierrc(?:\.[a-z0-9]+)?|prettier\.config\.[a-z0-9]+|\.prettierignore|\.gitignore|\.editorconfig|\.nvmrc|package(?:-lock)?\.json)$/i;

/** Two bounded watches latch relevant transient namespace changes, including newly created ignores. */
export function watchBackendInputs(repository: string) {
  const directories = [repository, path.join(repository, 'src')];
  const relevant = (directory: string, name: string) =>
    configuration.test(name) || (directory === directories[1] && name.toLowerCase() === 'main.ts');
  const names = () =>
    directories
      .map((directory) =>
        fs
          .readdirSync(directory)
          .filter((name) => relevant(directory, name))
          .map((name) => name.toLowerCase())
          .sort()
          .join('\0'),
      )
      .join('\n');
  const initial = names();
  let changed = false;
  const watchers: fs.FSWatcher[] = [];
  try {
    for (const directory of directories) {
      const watcher = fs.watch(directory, { persistent: false }, (_event, file) => {
        if (file === null || relevant(directory, file.toString())) changed = true;
      });
      watcher.on('error', () => {
        changed = true;
      });
      watchers.push(watcher);
    }
  } catch (error) {
    for (const watcher of watchers) watcher.close();
    throw error;
  }
  return {
    hasDrift() {
      try {
        changed ||= names() !== initial;
      } catch {
        changed = true;
      }
      return changed;
    },
    close() {
      for (const watcher of watchers) watcher.close();
    },
  };
}
