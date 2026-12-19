// Ember Vale — Dusk Courier: tiny static server for local playtesting.
//
// Serves game/ (next to this file) on port 8080, or $PORT when set.
// No directory listing, no caching, and a hard path-traversal guard:
// anything resolving outside game/ is a 404. Not part of the shipped
// game; it exists so a human (or a screenshot run) can open the page.

import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const GAME_ROOT: string = join(dirname(fileURLToPath(import.meta.url)), 'game');
const PORT: number = Number(process.env.PORT || 8080);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

// Map a request path to a file inside game/, or null when it escapes.
// The query string (shot mode, seeds) is not part of the file path.
function resolveRequestPath(rawUrl: string): string | null {
  let pathname: string;
  try {
    pathname = decodeURIComponent(rawUrl.split('?')[0].split('#')[0]);
  } catch {
    return null; // malformed percent-encoding
  }
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  const candidate: string = resolve(GAME_ROOT, `.${pathname}`);
  if (candidate !== GAME_ROOT && !candidate.startsWith(GAME_ROOT + sep)) return null;
  return candidate;
}

function send(res: ServerResponse, status: number, body: string, type: string): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method: string = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    send(res, 405, 'method not allowed\n', 'text/plain; charset=utf-8');
    return;
  }
  const filePath: string | null = resolveRequestPath(req.url || '/');
  if (!filePath) {
    send(res, 404, 'not found\n', 'text/plain; charset=utf-8');
    return;
  }
  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      send(res, 404, 'not found\n', 'text/plain; charset=utf-8');
      return;
    }
    const type: string = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'content-type': type,
      'content-length': info.size,
      'cache-control': 'no-store',
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    res.end(await readFile(filePath));
  } catch {
    send(res, 404, 'not found\n', 'text/plain; charset=utf-8');
  }
}

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  handle(req, res).catch(() => {
    if (!res.headersSent) send(res, 500, 'server error\n', 'text/plain; charset=utf-8');
    else res.end();
  });
});

server.listen(PORT, () => {
  console.log(`ember-vale: serving game/ on port ${PORT} (open /index.html, add ?shot=cover for a still frame)`);
});
