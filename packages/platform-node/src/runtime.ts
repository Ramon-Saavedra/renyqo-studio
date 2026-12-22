import path from 'node:path';
export function runtimePaths(localAppData: string) {
  if (!path.isAbsolute(localAppData) || localAppData.includes('#!sandbox.'))
    throw new Error('A canonical user LOCALAPPDATA path is required');
  const root = path.join(localAppData, 'RenyqoStudio');
  return Object.freeze({
    root,
    tools: path.join(root, 'tools'),
    state: path.join(root, 'state'),
    temporary: path.join(root, 'tmp'),
    store: path.join(root, 'pnpm-store'),
  });
}
