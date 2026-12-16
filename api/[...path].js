import { handleApiRequest } from '../src/server/api.js';
import { getStore } from '../src/server/runtime.js';

export default async function handler(request, response) {
  try {
    const handled = await handleApiRequest(request, response, await getStore());
    if (!handled) {
      response.statusCode = 404;
      response.end('API route not found.');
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
