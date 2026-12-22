import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

export type UiAsset = { file: string; mime: string; digest: string };

/** Fixed build inventory; paths never originate from client input. */
export function buildUiAssetMap(uiDirectory: string): Map<string, UiAsset> {
  const assets = new Map<string, UiAsset>();
  const walk = (relative: string) => {
    for (const entry of fs.readdirSync(path.join(uiDirectory, relative), { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      const file = path.join(uiDirectory, child);
      if (fs.lstatSync(file).isSymbolicLink()) throw Error('Linked UI asset denied');
      if (entry.isDirectory()) walk(child);
      else {
        const extension = path.extname(file);
        const mime =
          extension === '.html'
            ? 'text/html; charset=utf-8'
            : extension === '.js'
              ? 'text/javascript; charset=utf-8'
              : extension === '.css'
                ? 'text/css; charset=utf-8'
                : undefined;
        if (!mime) continue;
        const stat = fs.statSync(file);
        if (stat.nlink !== 1 || stat.size > 5 * 1024 ** 2) throw Error('Invalid UI artifact');
        assets.set('/' + child.replaceAll('\\', '/'), {
          file,
          mime,
          digest: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
        });
      }
    }
  };
  walk('');
  return assets;
}

export function registerAssetRoutes(app: FastifyInstance, assets: Map<string, UiAsset>): void {
  app.get('/favicon.ico', async (_, reply) => reply.code(204).send());
  app.get('/*', async (request, reply) => {
    const url = request.raw.url ?? '/';
    const asset = assets.get(url === '/' ? '/index.html' : url);
    if (!asset) throw Error('NOT_FOUND');
    const data = fs.readFileSync(asset.file);
    if (createHash('sha256').update(data).digest('hex') !== asset.digest)
      throw Error('RESOURCE_UNAVAILABLE');
    reply.type(asset.mime);
    return reply.send(data);
  });
}
