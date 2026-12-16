import { handleApiRequest } from '../src/server/api.js';
import { getStore } from '../src/server/runtime.js';

function restoreApiPath(request) {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  const route = url.searchParams.get('__apiPath');
  if (route === null) return;
  if (!route || route.startsWith('/') || route.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
    const error = new Error('API path is invalid.');
    error.status = 400;
    throw error;
  }
  url.pathname = `/api/${route}`;
  url.searchParams.delete('__apiPath');
  request.url = `${url.pathname}${url.search}`;
}

export default async function handler(request, response) {
  try {
    restoreApiPath(request);
    const handled = await handleApiRequest(request, response, await getStore());
    if (!handled) {
      response.statusCode = 404;
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.setHeader('Cache-Control', 'no-store');
      response.end(JSON.stringify({ error: 'API route not found.' }));
    }
  } catch (error) {
    console.error('Vercel API initialization failed:', error);
    if (!response.headersSent) {
      response.writeHead(error.status || 500, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      });
    }
    if (!response.writableEnded) {
      response.end(JSON.stringify({ error: error.status ? error.message : 'Internal server error.' }));
    }
  }
}
