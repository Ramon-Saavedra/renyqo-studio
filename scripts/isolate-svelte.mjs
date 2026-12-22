import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** TS7 svelte-check rewrites ambient declarations: it must only touch an isolated package copy. */
export function isolateSvelte(sourceRoot, uiRoot) {
  const source = fs.realpathSync(path.join(sourceRoot, 'apps/ui/node_modules/svelte'));
  const target = path.join(uiRoot, 'node_modules/svelte');
  if (fs.existsSync(target)) throw Error('Svelte isolation target already exists');
  const files = [];
  function walk(relative = '') {
    for (const entry of fs.readdirSync(path.join(source, relative), { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      if (entry.isSymbolicLink()) throw Error('Linked Svelte package file denied');
      if (entry.isDirectory()) walk(child);
      else files.push({ relative: child, sha256: digest(path.join(source, child)) });
    }
  }
  walk();
  fs.cpSync(source, target, {
    recursive: true,
    dereference: false,
    errorOnExist: true,
    force: false,
  });
  for (const file of files) {
    const original = path.join(source, file.relative),
      copy = path.join(target, file.relative);
    if (
      digest(copy) !== file.sha256 ||
      fs.statSync(copy, { bigint: true }).ino === fs.statSync(original, { bigint: true }).ino
    )
      throw Error('Svelte copy must preserve bytes without sharing writable file identity');
  }
  const configFile = path.join(uiRoot, 'tsconfig.json');
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8'));
  // Preserve the copied package's declared dependency resolution without sharing its writable files.
  const dependencies = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
    'typescript',
  ]);
  for (const name of dependencies) {
    const sibling = path.join(path.dirname(source), name);
    const fallback = path.join(sourceRoot, 'node_modules', name);
    const dependency = fs.existsSync(sibling) ? sibling : fallback;
    if (!fs.existsSync(dependency)) {
      if (pkg.peerDependenciesMeta?.[name]?.optional) continue;
      throw Error('Missing isolated Svelte dependency: ' + name);
    }
    const link = path.join(target, 'node_modules', name);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(fs.realpathSync(dependency), link, 'junction');
  }
  const mappings = { ...config.compilerOptions.paths };
  for (const [entry, conditions] of Object.entries(pkg.exports)) {
    if (conditions && typeof conditions === 'object' && typeof conditions.types === 'string') {
      const specifier = entry === '.' ? 'svelte' : 'svelte' + entry.slice(1);
      mappings[specifier] = [
        './' + path.relative(uiRoot, path.join(target, conditions.types)).replaceAll('\\', '/'),
      ];
    }
  }
  config.compilerOptions.paths = mappings;
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n');
  return {
    source,
    target,
    verifySourceUnchanged() {
      for (const file of files)
        if (digest(path.join(source, file.relative)) !== file.sha256)
          throw Error('UI checker mutated the installed Svelte package');
    },
  };
}
