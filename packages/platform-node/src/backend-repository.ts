import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { canonicalJson } from '@studio/engine';
import { parse, BackendContext } from '@studio/contracts';

const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export function fileDigest(file: string): string {
  const hash = createHash('sha256');
  const handle = fs.openSync(file, 'r');
  try {
    const bytes = Buffer.alloc(65536);
    let length;
    while ((length = fs.readSync(handle, bytes)) > 0) hash.update(bytes.subarray(0, length));
    return hash.digest('hex');
  } finally {
    fs.closeSync(handle);
  }
}
export interface RepositoryInput {
  file: string;
  sha256: string;
  device: string;
  inode: string;
}
export interface BackendCapture {
  context: BackendContext;
  cli: string;
  inputs: RepositoryInput[];
}

export function assertPlainPath(file: string, directory = false): void {
  const full = path.resolve(file);
  if (!/^[A-Za-z]:[\\/]/.test(full) || full.includes(':', 3) || /[\r\n\0]/.test(full))
    throw Error('Unsupported repository path');
  let current = full;
  while (current !== path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw Error('Repository indirection denied');
    current = path.dirname(current);
  }
  const stat = fs.lstatSync(full);
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
    throw Error('Repository file identity denied');
  if (fs.realpathSync.native(full).toLowerCase() !== full.toLowerCase())
    throw Error('Ambiguous repository path');
}

/** A concrete Backend profile, injected only by trusted composition or isolated tests. */
export class BackendRepository {
  static forInstallation(
    privateRoot: string,
    workspaceRoot: string,
    node: string,
    installationId: string,
    helperSha256: string,
  ) {
    if (
      path.resolve(node).toLowerCase() !==
      path.join(privateRoot, 'tools/node/22.24.0/node.exe').toLowerCase()
    )
      throw Error('Runtime identity mismatch');
    return new BackendRepository(
      path.resolve(privateRoot, '../../../Desktop/renyqo-folder/renyqo-app'),
      'https://github.com/Ramon-Saavedra/renyqo-app',
      node,
      installationId,
      helperSha256,
      'f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825',
      path.join(workspaceRoot, 'node_modules/prettier'),
    );
  }
  constructor(
    readonly root: string,
    private readonly expectedRemote: string,
    readonly node: string,
    private readonly installationId: string,
    private readonly helperSha256: string,
    private readonly expectedNodeSha256: string,
    private readonly approvedFormatterRoot: string,
    private readonly inspectGit?: (...args: string[]) => string,
  ) {}

  private git(...args: string[]): string {
    if (this.inspectGit) return this.inspectGit(...args);
    // No inherited Git config, helpers, hooks, pager, credentials, or executable search.
    const executable = 'C:/Program Files/Git/cmd/git.exe';
    const result = spawnSync(
      executable,
      [
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        '-C',
        this.root,
        ...args,
      ],
      {
        shell: false,
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 2 * 1024 ** 2,
        encoding: 'utf8',
        env: {
          SystemRoot: process.env.SystemRoot ?? 'C:/Windows',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: 'NUL',
          GIT_TERMINAL_PROMPT: '0',
          GIT_PAGER: 'cat',
        },
      },
    );
    if (result.status !== 0 || result.error) throw Error('Repository Git inspection failed');
    return result.stdout.trimEnd();
  }

  async capture(): Promise<BackendCapture> {
    assertPlainPath(this.root, true);
    assertPlainPath(path.join(this.root, '.git'), true);
    for (const name of ['config', 'HEAD', 'index', 'packed-refs']) {
      const file = path.join(this.root, '.git', name);
      if (fs.existsSync(file)) assertPlainPath(file);
    }
    const head = fs.readFileSync(path.join(this.root, '.git/HEAD'), 'utf8').trim();
    if (!/^ref: refs\/heads\/[A-Za-z0-9._/-]+$/.test(head) || head.includes('..'))
      throw Error('Unsupported checkout reference');
    const headRef = path.join(this.root, '.git', head.slice(5));
    if (fs.existsSync(headRef)) assertPlainPath(headRef);
    const gitConfig = fs.readFileSync(path.join(this.root, '.git/config'), 'utf8');
    if (
      /\[\s*(include|includeIf|filter)\b|\b(worktree|fsmonitor)\s*=/i.test(gitConfig) ||
      ['commondir', 'objects/info/alternates'].some((name) =>
        fs.existsSync(path.join(this.root, '.git', name)),
      )
    )
      throw Error('Unsupported repository configuration');
    const canonical = path.resolve(this.root);
    if (
      path.resolve(this.git('rev-parse', '--show-toplevel')).toLowerCase() !==
      canonical.toLowerCase()
    )
      throw Error('Repository identity mismatch');
    const remotes = this.git('remote').split(/\r?\n/);
    if (remotes.length !== 1 || remotes[0] !== 'origin')
      throw Error('Ambiguous repository identity');
    const remote = this.git('remote', 'get-url', '--all', 'origin');
    if (remote.replace(/\.git$/, '') !== this.expectedRemote.replace(/\.git$/, ''))
      throw Error('Repository identity mismatch');
    const commit = this.git('rev-parse', '--verify', 'HEAD');
    const branch = this.git('symbolic-ref', '--short', 'HEAD');
    if (!/^[a-f0-9]{40}$/.test(commit) || !branch) throw Error('Ambiguous checkout identity');
    const inputs: RepositoryInput[] = [];
    const add = (file: string) => {
      assertPlainPath(file);
      const stat = fs.statSync(file, { bigint: true });
      const maximum = path.resolve(file) === path.resolve(this.node) ? 128n : 64n;
      if (stat.size > maximum * 1024n ** 2n) throw Error('Repository input size limit');
      inputs.push({
        file: path.resolve(file),
        sha256: fileDigest(file),
        device: String(stat.dev),
        inode: String(stat.ino),
      });
    };
    const target = path.join(canonical, 'src/main.ts');
    add(target);
    add(path.join(canonical, 'package.json'));
    const nodeProfile = path.join(canonical, '.nvmrc');
    add(nodeProfile);
    const repositoryPackage = JSON.parse(
      fs.readFileSync(path.join(canonical, 'package.json'), 'utf8'),
    );
    if (
      fs.readFileSync(nodeProfile, 'utf8').trim().replace(/^v/, '') !== '22.24.0' ||
      repositoryPackage.engines?.node !== '>=22.24.0 <23'
    )
      throw Error('Backend runtime profile mismatch');
    for (const name of ['config', 'HEAD', 'index', 'packed-refs']) {
      const file = path.join(canonical, '.git', name);
      if (fs.existsSync(file)) add(file);
    }
    const ref = path.join(canonical, '.git/refs/heads', branch);
    if (fs.existsSync(ref)) add(ref);
    const lock = path.join(canonical, 'package-lock.json');
    add(lock);
    const lockValue = JSON.parse(fs.readFileSync(lock, 'utf8'));
    if (lockValue.packages?.['node_modules/prettier']?.version !== '3.10.3')
      throw Error('Formatter lock version mismatch');
    const configFiles: string[] = [nodeProfile];
    // Config above the checkout, executable config, plugins, and nested overrides are not approved.
    const configNames = [
      'package.json',
      '.prettierrc',
      '.prettierrc.json',
      '.prettierrc.yml',
      '.prettierrc.yaml',
      '.prettierrc.json5',
      '.prettierrc.toml',
      '.prettierrc.js',
      '.prettierrc.cjs',
      '.prettierrc.mjs',
      '.prettierrc.ts',
      '.prettierrc.cts',
      '.prettierrc.mts',
      'prettier.config.js',
      'prettier.config.cjs',
      'prettier.config.mjs',
      'prettier.config.ts',
      'prettier.config.cts',
      'prettier.config.mts',
      '.editorconfig',
      '.prettierignore',
      '.gitignore',
    ];
    for (const dir of [canonical, path.join(canonical, 'src')]) {
      for (const name of configNames) {
        const file = path.join(dir, name);
        if (!fs.existsSync(file)) continue;
        if (
          dir !== canonical ||
          ![
            'package.json',
            '.prettierrc',
            '.gitignore',
            '.prettierignore',
            '.editorconfig',
          ].includes(name)
        )
          throw Error('Unsupported formatting configuration');
        if (!inputs.some((x) => x.file === path.resolve(file))) add(file);
        configFiles.push(file);
      }
    }
    const config = JSON.parse(fs.readFileSync(path.join(canonical, '.prettierrc'), 'utf8'));
    let ancestor = path.dirname(canonical);
    while (ancestor !== path.dirname(ancestor)) {
      if (fs.existsSync(path.join(ancestor, '.editorconfig')))
        throw Error('Unsupported ancestor editor configuration');
      ancestor = path.dirname(ancestor);
    }
    const allowed = new Set(['singleQuote', 'trailingComma', 'endOfLine']);
    if (
      !config ||
      Array.isArray(config) ||
      typeof config !== 'object' ||
      Object.keys(config).some((key) => !allowed.has(key))
    )
      throw Error('Unsupported formatting configuration');
    if (JSON.parse(fs.readFileSync(path.join(canonical, 'package.json'), 'utf8')).prettier)
      throw Error('Ambiguous formatting configuration');
    const formatter = path.join(canonical, 'node_modules/prettier');
    assertPlainPath(formatter, true);
    assertPlainPath(path.join(formatter, 'package.json'));
    const pkg = JSON.parse(fs.readFileSync(path.join(formatter, 'package.json'), 'utf8'));
    if (pkg.name !== 'prettier' || pkg.version !== '3.10.3' || pkg.bin !== './bin/prettier.cjs')
      throw Error('Formatter identity/version mismatch');
    const cli = path.join(formatter, 'bin/prettier.cjs');
    function walk(dir: string): void {
      assertPlainPath(dir, true);
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (dir === formatter && entry.name === 'node_modules')
          throw Error('Unsupported formatter dependency layout');
        if (entry.isDirectory()) walk(file);
        else add(file);
      }
    }
    walk(formatter);
    const cachePath = path.join(canonical, 'node_modules/.cache/prettier/.prettier-cache');
    for (const dir of [path.dirname(path.dirname(cachePath)), path.dirname(cachePath)]) {
      try {
        fs.lstatSync(dir);
        assertPlainPath(dir, true);
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
      }
    }
    let cacheState: 'absent' | 'protected' = 'absent';
    try {
      fs.lstatSync(cachePath);
      add(cachePath);
      cacheState = 'protected';
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
    }
    const referenceNames: string[] = [];
    function referenceFiles(dir: string, relative = ''): void {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const name = path.join(relative, entry.name);
        // pnpm self-command shims are installation metadata, absent from the published package.
        if (relative === '' && entry.name === 'node_modules') continue;
        if (entry.isSymbolicLink()) throw Error('Linked approved formatter input denied');
        if (entry.isDirectory()) referenceFiles(path.join(dir, entry.name), name);
        else referenceNames.push(name);
      }
    }
    referenceFiles(fs.realpathSync(this.approvedFormatterRoot));
    if (
      referenceNames.length !==
      inputs.filter((item) => item.file.startsWith(formatter + path.sep)).length
    )
      throw Error('Formatter package inventory mismatch');
    for (const input of inputs.filter((item) => item.file.startsWith(formatter + path.sep))) {
      const reference = path.join(this.approvedFormatterRoot, path.relative(formatter, input.file));
      if (!fs.existsSync(reference) || fileDigest(reference) !== input.sha256)
        throw Error('Formatter package integrity mismatch');
    }
    if (inputs.length > 512) throw Error('Formatter package input limit');
    add(this.node);
    if (fileDigest(this.node) !== this.expectedNodeSha256) throw Error('Runtime identity mismatch');
    const prettier = (await import(pathToFileURL(path.join(formatter, 'index.mjs')).href)) as {
      version: string;
      getFileInfo: (
        file: string,
        options: object,
      ) => Promise<{ ignored: boolean; inferredParser: string | null }>;
    };
    if (prettier.version !== '3.10.3') throw Error('Formatter implementation version mismatch');
    const info = await prettier.getFileInfo(target, {
      ignorePath: ['.gitignore', '.prettierignore']
        .map((name) => path.join(canonical, name))
        .filter(fs.existsSync),
      resolveConfig: false,
      withNodeModules: false,
    });
    if (info.ignored || info.inferredParser !== 'typescript')
      throw Error('Target is ignored or unsupported');
    inputs.sort((a, b) => a.file.localeCompare(b.file));
    const fingerprint = (files: RepositoryInput[]) => digest(JSON.stringify(files));
    const workingTree = this.git(
      'status',
      '--porcelain=v1',
      '--untracked-files=all',
      '--',
      'src/main.ts',
      '.nvmrc',
      'package.json',
      'package-lock.json',
      '.prettier*',
      'prettier.config.*',
      '.editorconfig',
      '.gitignore',
      'src/.prettier*',
      'src/prettier.config.*',
      'src/.editorconfig',
    );
    const context = parse(BackendContext, {
      checkId: 'be.format.file',
      installationId: this.installationId,
      helperSha256: this.helperSha256,
      repository: canonical,
      remote,
      branch,
      commit,
      workingTreeSha256: digest(workingTree),
      workingTree,
      target: 'src/main.ts',
      targetSha256: fileDigest(target),
      configurationSha256: fingerprint(inputs.filter((x) => configFiles.includes(x.file))),
      lockSha256: fileDigest(lock),
      nodeSha256: this.expectedNodeSha256,
      formatterVersion: '3.10.3',
      nodeExecutable: path.resolve(this.node),
      formatterEntrypoint: cli,
      formatterSha256: fingerprint(inputs.filter((x) => x.file.startsWith(formatter + path.sep))),
      inputsSha256: fingerprint(inputs),
      policyVersion: 2,
      cachePolicy: 'disabled-private-attempt',
      backendCache: {
        path: cachePath,
        state: cacheState,
        ...(cacheState === 'protected' ? { sha256: fileDigest(cachePath) } : {}),
      },
    });
    // The second file observation detects races during preflight itself.
    for (const input of inputs)
      if (fileDigest(input.file) !== input.sha256) throw Error('PLAN_STALE');
    return { context, cli, inputs };
  }

  async revalidate(expected: BackendContext): Promise<BackendCapture> {
    try {
      const current = await this.capture();
      if (canonicalJson(current.context) !== canonicalJson(expected)) throw Error('PLAN_STALE');
      return current;
    } catch (error) {
      throw Error('PLAN_STALE', { cause: error });
    }
  }
}
