import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createStore } from './store.js';

test('JSON store persists accounts, access grants, and security state', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'client-work-store-'));
  const previousDatabaseUrl = process.env.DATABASE_URL;
  const previousPostgresUrl = process.env.POSTGRES_URL;
  const previousVercel = process.env.VERCEL;
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.VERCEL;

  try {
    const store = await createStore({ databaseDirectory: directory });
    await store.mutateState(state => {
      state.users.push({ id: 'user-1', username: 'test_user' });
      state.tasks.push({ id: 'project-1', ownerId: 'user-1' });
      state.shares['project-1'] = [{ userId: 'user-2', role: 'viewer' }];
      state.security.sessions.sessionId = {
        userId: 'user-1',
        sessionVersion: 0,
        expiresAt: Date.now() + 60_000
      };
      return state;
    });

    const reloaded = await createStore({ databaseDirectory: directory });
    const state = await reloaded.readState();
    assert.equal(state.users[0].username, 'test_user');
    assert.equal(state.tasks[0].ownerId, 'user-1');
    assert.deepEqual(state.shares['project-1'], [{ userId: 'user-2', role: 'viewer' }]);
    assert.equal(state.security.sessions.sessionId.userId, 'user-1');
    assert.ok(JSON.parse(await readFile(join(directory, 'security.json'), 'utf8')).sessions.sessionId);
  } finally {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    if (previousPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = previousPostgresUrl;
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
    await rm(directory, { recursive: true, force: true });
  }
});
