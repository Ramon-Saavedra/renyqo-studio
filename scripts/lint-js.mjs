import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

export function javascriptInputs(root) {
  const files = [];
  function walk(directory) {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      if (item.name === 'node_modules' || item.name === '.git') continue;
      const file = path.join(directory, item.name);
      if (item.isSymbolicLink()) throw Error('Linked quality source denied: ' + file);
      if (item.isDirectory()) walk(file);
      else if (/\.(?:mjs|cjs|js)$/.test(item.name)) files.push(file);
    }
  }
  walk(root);
  if (!files.length) throw Error('No JavaScript quality inputs');
  return files.sort();
}

export async function lintJavaScript(root) {
  const files = javascriptInputs(root);
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: path.join(root, 'eslint.config.mjs'),
    errorOnUnmatchedPattern: true,
  });
  for (const file of files)
    if (await eslint.isPathIgnored(file)) throw Error('Intended JavaScript input ignored: ' + file);
  const results = await eslint.lintFiles(files);
  if (results.length !== files.length || results.some((result) => !files.includes(result.filePath)))
    throw Error('Incomplete JavaScript lint coverage');
  const formatter = await eslint.loadFormatter('stylish');
  process.stdout.write(formatter.format(results));
  const errors = results.reduce(
    (sum, result) => sum + result.errorCount + result.fatalErrorCount,
    0,
  );
  const warnings = results.reduce((sum, result) => sum + result.warningCount, 0);
  console.log(
    JSON.stringify({
      gate: 'eslint',
      files: files.map((file) => path.relative(root, file).replaceAll('\\', '/')),
      errors,
      warnings,
    }),
  );
  if (errors || warnings) throw Error('ESLint errors or warnings are forbidden');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) throw Error('Lint accepts no arguments');
  await lintJavaScript(fileURLToPath(new URL('../', import.meta.url)));
}
