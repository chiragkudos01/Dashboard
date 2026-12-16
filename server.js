import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { handleApiRequest } from './src/server/api.js';
import { getStore } from './src/server/runtime.js';

const root = dirname(fileURLToPath(import.meta.url));
const distributionDirectory = join(root, 'dist');
const production = process.argv.includes('--production');
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 5173);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

async function serveProduction(request, response) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' });
    response.end('Method not allowed.');
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, `http://${host}:${port}`).pathname);
  } catch {
    response.writeHead(400);
    response.end('Invalid URL.');
    return;
  }

  const requestedPath = pathname.replace(/^[/\\]+/, '');
  const candidate = resolve(distributionDirectory, requestedPath || 'index.html');
  const relativePath = relative(distributionDirectory, candidate);
  if (relativePath.startsWith(`..${sep}`) || relativePath === '..') {
    response.writeHead(403);
    response.end('Forbidden.');
    return;
  }

  let file = candidate;
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    file = join(distributionDirectory, 'index.html');
  }

  try {
    const contents = await readFile(file);
    response.writeHead(200, {
      'Content-Type': mimeTypes[extname(file)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(request.method === 'HEAD' ? undefined : contents);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Production files are unavailable. Run npm run build first.');
  }
}

await getStore();
const httpServer = createServer((request, response) => {
  void (async () => {
    if (await handleApiRequest(request, response, await getStore())) return;
    if (production) {
      await serveProduction(request, response);
      return;
    }
    vite.middlewares(request, response, error => {
      if (error) {
        response.statusCode = 500;
        response.end(error.message);
      } else if (!response.writableEnded) {
        response.statusCode = 404;
        response.end('Not found.');
      }
    });
  })().catch(error => {
    console.error('Request failed:', error);
    if (!response.headersSent) response.statusCode = 500;
    if (!response.writableEnded) response.end('Internal server error.');
  });
});

let vite;
if (!production) {
  vite = await createViteServer({
    server: { middlewareMode: true, hmr: { server: httpServer } },
    appType: 'spa'
  });
}

await new Promise((resolveListen, rejectListen) => {
  httpServer.once('error', rejectListen);
  httpServer.listen(port, host, resolveListen);
});
console.log(`Client work dashboard available at http://${host}:${port}/`);

async function shutdown() {
  if (vite) await vite.close();
  httpServer.close(async () => {
    const store = await getStore();
    if (store.close) await store.close();
    process.exit(0);
  });
}

process.once('SIGINT', () => { void shutdown(); });
process.once('SIGTERM', () => { void shutdown(); });
