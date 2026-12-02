// Serves the built web UI, falling back to index.html for client-side routes.

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import path from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

export async function serveStatic(webRoot: string, pathname: string, response: ServerResponse): Promise<void> {
  const requested = path.join(webRoot, path.normalize(decodeURIComponent(pathname)));
  const inside = requested === webRoot || requested.startsWith(webRoot + path.sep);
  const file = inside && (await isFile(requested)) ? requested : path.join(webRoot, 'index.html');

  if (!(await isFile(file))) {
    response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('The web UI is not built. Run `npm run build`, or use `npm run dev`.\n');
    return;
  }
  const hashed = file.includes(`${path.sep}assets${path.sep}`);
  response.writeHead(200, {
    'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
    'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).pipe(response);
}

const isFile = (file: string): Promise<boolean> =>
  stat(file).then(
    (info) => info.isFile(),
    () => false,
  );
