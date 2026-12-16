import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectTasks } from './tasks.js';

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function mockTaskServer(initialTasks = []) {
  let tasks = [...initialTasks];
  const requests = [];
  const fetchImpl = async (path, options = {}) => {
    requests.push([path, options]);
    if (path === '/api/tasks/import' && options.method === 'POST') {
      const imported = JSON.parse(options.body);
      const known = new Set(tasks.map(task => task.id));
      tasks = [...tasks, ...imported.filter(task => !known.has(task.id))];
      return response(tasks);
    }
    if (path === '/api/tasks') return response(tasks);

    const match = /^\/api\/tasks\/([^/]+)$/.exec(path);
    assert.ok(match, `Unexpected request path: ${path}`);
    const id = decodeURIComponent(match[1]);
    if (options.method === 'PUT') {
      const task = JSON.parse(options.body);
      tasks = tasks.filter(current => current.id !== id).concat(task);
    } else if (options.method === 'DELETE') {
      tasks = tasks.filter(task => task.id !== id);
    }
    return response(tasks);
  };
  return { fetchImpl, requests, getTasks: () => tasks };
}

function mockStorage(tasks) {
  const values = new Map(tasks === undefined ? [] : [['tasks', JSON.stringify(tasks)]]);
  return {
    getItem: key => values.get(key) ?? null,
    removeItem: key => values.delete(key),
    getTasks: () => values.get('tasks')
  };
}

test('JSON task storage loads, updates, and deletes tasks through the local API', async () => {
  const server = mockTaskServer([{ id: 'existing', name: 'Existing' }]);
  const storage = mockStorage();
  let loaded;
  let status;
  const database = await connectTasks({
    fetchImpl: server.fetchImpl,
    storage,
    onTasks: tasks => { loaded = tasks },
    onStatus: message => { status = message }
  });

  assert.equal(loaded[0].id, 'existing');
  assert.equal(status, 'Tasks are saved in database/tasks.json.');
  await database.set({ id: 'new', name: 'New task' });
  await database.del('existing');
  assert.deepEqual(server.getTasks().map(task => task.id), ['new']);
  assert.deepEqual(loaded.map(task => task.id), ['new']);
  assert.equal(storage.getTasks(), undefined);
});

test('JSON task storage does not require an optional status callback', async () => {
  const server = mockTaskServer([{ id: 'existing', name: 'Existing' }]);
  let loaded;

  await connectTasks({
    fetchImpl: server.fetchImpl,
    storage: mockStorage(),
    onTasks: tasks => { loaded = tasks }
  });

  assert.deepEqual(loaded, [{ id: 'existing', name: 'Existing' }]);
});

test('existing browser tasks are merged into JSON and removed only after migration succeeds', async () => {
  const server = mockTaskServer([{ id: 'existing', name: 'Server copy' }]);
  const storage = mockStorage([
    { id: 'legacy', name: 'Browser task' },
    { id: 'existing', name: 'Older browser copy' }
  ]);
  let loaded;

  await connectTasks({
    fetchImpl: server.fetchImpl,
    storage,
    onTasks: tasks => { loaded = tasks },
    onStatus: () => {}
  });

  assert.deepEqual(loaded, [
    { id: 'existing', name: 'Server copy' },
    { id: 'legacy', name: 'Browser task' }
  ]);
  assert.deepEqual(server.getTasks(), loaded);
  assert.equal(storage.getTasks(), undefined);
  assert.equal(server.requests[1][0], '/api/tasks/import');
  assert.equal(server.requests[1][1].method, 'POST');
});

test('browser data remains intact when JSON migration fails', async () => {
  const storage = mockStorage([{ id: 'legacy', name: 'Browser task' }]);
  const fetchImpl = async (path, options = {}) => {
    if (path === '/api/tasks/import') {
      return response({ error: 'write failed' }, 500);
    }
    if (path === '/api/tasks') {
      return response([]);
    }
    throw new Error(`Unexpected request: ${path}`);
  };

  await assert.rejects(connectTasks({
    fetchImpl,
    storage,
    onTasks: () => {},
    onStatus: () => {}
  }), /write failed/);
  assert.deepEqual(JSON.parse(storage.getTasks()), [{ id: 'legacy', name: 'Browser task' }]);
});
