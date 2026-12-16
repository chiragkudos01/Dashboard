const TASK_KEY = 'tasks';
const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function request(fetchImpl, path, options = {}) {
  let response;
  try {
    response = await fetchImpl(path, options);
  } catch (error) {
    throw new Error('Could not connect to the local task server. Start the app with npm run dev.', { cause: error });
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(payload?.error || `Task server request failed (${response.status}).`);
  }
  return payload;
}

function readLegacyTasks(storage) {
  if (!storage) return { exists: false, tasks: [] };
  const saved = storage.getItem(TASK_KEY);
  if (saved === null) return { exists: false, tasks: [] };

  let tasks;
  try {
    tasks = JSON.parse(saved);
  } catch (error) {
    throw new Error('Browser task data is not valid JSON; it was left unchanged.', { cause: error });
  }
  if (!Array.isArray(tasks) || tasks.some(task => !task || typeof task.id !== 'string')) {
    throw new Error('Browser task data has an invalid format; it was left unchanged.');
  }
  return { exists: true, tasks };
}

export async function connectTasks({
  onTasks,
  onStatus,
  onError,
  fetchImpl = globalThis.fetch,
  storage = globalThis.localStorage
}) {
  try {
    if (typeof fetchImpl !== 'function') throw new Error('This browser does not support the task server connection.');

    let tasks = await request(fetchImpl, '/api/tasks');
    if (!Array.isArray(tasks) || tasks.some(task => !task || typeof task.id !== 'string')) {
      throw new Error('The task JSON file has an invalid format.');
    }

    const legacy = readLegacyTasks(storage);
    if (legacy.tasks.length) {
      tasks = await request(fetchImpl, '/api/tasks/import', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(legacy.tasks)
      });
      if (!Array.isArray(tasks)) throw new Error('The task server returned an invalid migration response.');
    }

    if (legacy.exists) storage.removeItem(TASK_KEY);
    onStatus?.('Tasks are saved in database/tasks.json.');
    onTasks(tasks);

    return {
      initialTasks: tasks,
      set: async task => {
        const saved = await request(fetchImpl, `/api/tasks/${encodeURIComponent(task.id)}`, {
          method: 'PUT',
          headers: JSON_HEADERS,
          body: JSON.stringify(task)
        });
        if (!Array.isArray(saved)) throw new Error('The task server returned an invalid save response.');
        tasks = saved;
        onTasks(tasks);
      },
      del: async id => {
        const saved = await request(fetchImpl, `/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (!Array.isArray(saved)) throw new Error('The task server returned an invalid delete response.');
        tasks = saved;
        onTasks(tasks);
      },
      getShares: id => request(fetchImpl, `/api/tasks/${encodeURIComponent(id)}/shares`),
      shareByEmail: (id, email, role) => request(fetchImpl, `/api/tasks/${encodeURIComponent(id)}/shares`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ email, role })
      }),
      removeShare: (id, userId) => request(fetchImpl, `/api/tasks/${encodeURIComponent(id)}/shares`, {
        method: 'DELETE',
        headers: JSON_HEADERS,
        body: JSON.stringify({ userId })
      })
    };
  } catch (error) {
    onError?.(error);
    throw error;
  }
}
