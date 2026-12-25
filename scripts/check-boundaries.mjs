import { assertPolicy } from './store-policy.mjs';
import { fileURLToPath } from 'node:url';
assertPolicy(fileURLToPath(new URL('../', import.meta.url)));
import * as ts from 'typescript/ast';
import { API } from 'typescript/sync';
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
const api = new API({ runExternalCode: false, maxResponseBytesPerPage: 1048576 });
try {
  const root = process.cwd();
  const allowed = {
    contracts: ['@sinclair/typebox'],
    engine: ['@studio/contracts'],
    'platform-node': ['@studio/contracts', '@studio/engine', 'better-sqlite3'],
    runner: ['@studio/contracts', '@studio/platform-node', 'fastify'],
    ui: ['@studio/contracts', 'svelte'],
  };
  const graph = new Map();
  function files(dir) {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .flatMap((e) =>
        e.isDirectory()
          ? files(path.join(dir, e.name))
          : /\.(?:ts|svelte)$/.test(e.name)
            ? [path.join(dir, e.name)]
            : [],
      );
  }
  for (const [pkg, deps] of Object.entries(allowed))
    for (const file of files(
      path.join(root, ['runner', 'ui'].includes(pkg) ? 'apps' : 'packages', pkg, 'src'),
    )) {
      const edges = [];
      graph.set(file, edges);
      const lease = api.createSourceFile(
        file,
        file.endsWith('.svelte')
          ? [...fs.readFileSync(file, 'utf8').matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
              .map((match) => match[1])
              .join('\n')
          : fs.readFileSync(file, 'utf8'),
      );
      const source = lease.sourceFile;
      function inspect(node) {
        let spec;
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
          spec = node.moduleSpecifier;
        if (ts.isImportEqualsDeclaration(node)) throw Error('Import aliases denied');
        if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
          spec = node.argument.literal;
        if (
          ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            node.expression.getText(source) === 'require')
        ) {
          // One reviewed metadata load follows full package verification; this is not a general import escape.
          const verifiedFormatterMetadata =
            pkg === 'platform-node' &&
            path.relative(root, file).replaceAll('\\', '/') ===
              'packages/platform-node/src/backend-repository.ts' &&
            node.expression.kind === ts.SyntaxKind.ImportKeyword &&
            node.arguments.length === 1 &&
            node.arguments[0].getText(source) ===
              "pathToFileURL(path.join(formatter, 'index.mjs')).href";
          if (!verifiedFormatterMetadata) {
            if (node.arguments.length !== 1 || !ts.isStringLiteral(node.arguments[0]))
              throw Error('Dynamic dependency denied ' + file);
            spec = node.arguments[0];
          }
        }
        if (spec) {
          if (!ts.isStringLiteral(spec)) throw Error('Nonliteral dependency');
          const value = spec.text;
          if (value.startsWith('.')) {
            const resolved = path.resolve(path.dirname(file), value).replace(/\.js$/, '.ts');
            if (
              !resolved.startsWith(
                path.join(root, ['runner', 'ui'].includes(pkg) ? 'apps' : 'packages', pkg, 'src') +
                  path.sep,
              )
            )
              throw Error('Private package boundary ' + file);
            if (!fs.existsSync(resolved)) throw Error('Unresolved import ' + value);
            edges.push(resolved);
          } else if (value.startsWith('node:') || builtinModules.includes(value)) {
            if (pkg !== 'platform-node' && pkg !== 'runner') throw Error('OS dependency in ' + pkg);
          } else if (!deps.some((d) => value === d || value.startsWith(d + '/')))
            throw Error('Forbidden dependency ' + value);
        }
        node.forEachChild(inspect);
      }
      inspect(source);
      lease.dispose();
    }
  const active = new Set(),
    done = new Set();
  function visit(file) {
    if (active.has(file)) throw Error('Import cycle ' + file);
    if (done.has(file)) return;
    active.add(file);
    for (const dep of graph.get(file) || []) visit(dep);
    active.delete(file);
    done.add(file);
  }
  for (const file of graph.keys()) visit(file);
  console.log('Package boundaries and cycles verified');
} finally {
  api[Symbol.dispose]();
}
