import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';

const directory = await mkdtemp(join(tmpdir(), 'client-work-vercel-'));
const previous = {
  databaseDir: process.env.DATABASE_DIR,
  databaseUrl: process.env.DATABASE_URL,
  postgresUrl: process.env.POSTGRES_URL,
  vercel: process.env.VERCEL
};
process.env.DATABASE_DIR = directory;
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
delete process.env.VERCEL;
const { default: handler } = await import('./[...path].js');
if (previous.databaseDir === undefined) delete process.env.DATABASE_DIR;
else process.env.DATABASE_DIR = previous.databaseDir;
if (previous.databaseUrl === undefined) delete process.env.DATABASE_URL;
else process.env.DATABASE_URL = previous.databaseUrl;
if (previous.postgresUrl === undefined) delete process.env.POSTGRES_URL;
else process.env.POSTGRES_URL = previous.postgresUrl;
if (previous.vercel === undefined) delete process.env.VERCEL;
else process.env.VERCEL = previous.vercel;

function request(method, url, body, cookie) {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  stream.method = method;
  stream.url = url;
  stream.headers = { host: 'localhost' };
  stream.socket = { remoteAddress: '127.0.0.1' };
  if (body !== undefined) {
    stream.body = body;
    stream.headers.origin = 'http://localhost';
    stream.headers['content-type'] = 'application/json';
  }
  if (cookie) stream.headers.cookie = cookie;
  return stream;
}

function response() {
  const headers = {};
  return {
    headers,
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    writeHead(status, values = {}) {
      this.statusCode = status;
      for (const [name, value] of Object.entries(values)) headers[name.toLowerCase()] = value;
    },
    end(value = '') {
      this.body = value;
      this.writableEnded = true;
    },
    json() { return JSON.parse(this.body); }
  };
}

test('Vercel catch-all dispatches auth API requests through persistent storage', async t => {
  t.after(() => rm(directory, { recursive: true, force: true }));
  const unauthenticated = response();
  await handler(request('GET', '/api/auth/me'), unauthenticated);
  assert.equal(unauthenticated.statusCode, 401);

  const registered = response();
  await handler(request('POST', '/api/auth/register', {
    username: 'vercel_user',
    name: 'Vercel User',
    email: 'vercel@example.test',
    password: 'a-secure-vercel-password'
  }), registered);
  assert.equal(registered.statusCode, 201);
  assert.equal(registered.json().name, 'Vercel User');
  const cookie = registered.headers['set-cookie'].split(';', 1)[0];

  const authenticated = response();
  await handler(request('GET', '/api/auth/me', undefined, cookie), authenticated);
  assert.equal(authenticated.statusCode, 200);
  assert.equal(authenticated.json().username, 'vercel_user');
});
