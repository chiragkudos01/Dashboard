import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import pg from 'pg';

const { Pool } = pg;
const defaultDatabaseDirectory = join(process.cwd(), 'database');
const emptySecurity = () => ({
  loginAttempts: {},
  sessions: {},
  recoveryCodes: {},
  resetTokens: {},
  recoveryRequestsByIp: {},
  recoveryRequestsByEmail: {}
});

function emptyState() {
  return { tasks: [], users: [], shares: {}, security: emptySecurity() };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeState(value) {
  const state = value && typeof value === 'object' && !Array.isArray(value) ? value : emptyState();
  return {
    tasks: Array.isArray(state.tasks) ? state.tasks : [],
    users: Array.isArray(state.users) ? state.users : [],
    shares: state.shares && typeof state.shares === 'object' && !Array.isArray(state.shares) ? state.shares : {},
    security: { ...emptySecurity(), ...(state.security || {}) }
  };
}

async function readJsonFile(file, fallback, validate) {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (!validate(parsed)) throw new Error(`${file} contains invalid JSON data.`);
    return parsed;
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

async function writeJsonFile(file, value) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporary, file);
}

async function readLocalState(databaseDirectory) {
  const [tasks, users, shares, security] = await Promise.all([
    readJsonFile(join(databaseDirectory, 'tasks.json'), [], value => Array.isArray(value)),
    readJsonFile(join(databaseDirectory, 'users.json'), [], value => Array.isArray(value)),
    readJsonFile(join(databaseDirectory, 'shares.json'), {}, value => value && typeof value === 'object' && !Array.isArray(value)),
    readJsonFile(join(databaseDirectory, 'security.json'), emptySecurity(), value => value && typeof value === 'object' && !Array.isArray(value))
  ]);
  return normalizeState({ tasks, users, shares, security });
}

function mergeById(existing, incoming, idField = 'id') {
  const result = [...existing];
  const ids = new Set(existing.map(item => item[idField]));
  for (const item of incoming) {
    if (!ids.has(item[idField])) {
      result.push(item);
      ids.add(item[idField]);
    }
  }
  return result;
}

function mergeState(existing, incoming) {
  const shares = { ...existing.shares };
  for (const [taskId, grants] of Object.entries(incoming.shares)) {
    const current = shares[taskId] || [];
    shares[taskId] = mergeById(current, grants, 'userId');
  }
  return normalizeState({
    tasks: mergeById(existing.tasks, incoming.tasks),
    users: mergeById(existing.users, incoming.users),
    shares,
    security: existing.security
  });
}

class JsonStore {
  constructor(databaseDirectory) {
    this.databaseDirectory = databaseDirectory;
    this.files = {
      tasks: join(databaseDirectory, 'tasks.json'),
      users: join(databaseDirectory, 'users.json'),
      shares: join(databaseDirectory, 'shares.json'),
      security: join(databaseDirectory, 'security.json')
    };
    this.queue = Promise.resolve();
    this.state = null;
  }

  async initialize() {
    await mkdir(this.databaseDirectory, { recursive: true });
    this.state = await readLocalState(this.databaseDirectory);
    for (const [key, file] of Object.entries(this.files)) {
      try {
        await readFile(file);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await writeJsonFile(file, this.state[key]);
      }
    }
    return this;
  }

  async readState() {
    await this.queue;
    return clone(this.state);
  }

  mutateState(update) {
    const operation = this.queue.then(async () => {
      const next = normalizeState(await update(clone(this.state)));
      for (const [key, file] of Object.entries(this.files)) await writeJsonFile(file, next[key]);
      this.state = next;
      return clone(next);
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}

class PostgresStore {
  constructor(pool, databaseDirectory) {
    this.pool = pool;
    this.databaseDirectory = databaseDirectory;
  }

  async initialize() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS client_work_state (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        payload JSONB NOT NULL,
        source_imported BOOLEAN NOT NULL DEFAULT FALSE
      )
    `);
    await this.pool.query(
      'INSERT INTO client_work_state (id, payload) VALUES (1, $1::jsonb) ON CONFLICT (id) DO NOTHING',
      [JSON.stringify(emptyState())]
    );
    await this.importLocalState();
    return this;
  }

  async importLocalState() {
    const local = await readLocalState(this.databaseDirectory);
    const hasLocalData = local.tasks.length || local.users.length || Object.keys(local.shares).length;
    if (!hasLocalData) return;

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [168417533]);
      const result = await client.query('SELECT payload, source_imported FROM client_work_state WHERE id = 1 FOR UPDATE');
      if (!result.rows[0].source_imported) {
        const merged = mergeState(normalizeState(result.rows[0].payload), local);
        await client.query(
          'UPDATE client_work_state SET payload = $1::jsonb, source_imported = TRUE WHERE id = 1',
          [JSON.stringify(merged)]
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async readState() {
    const result = await this.pool.query('SELECT payload FROM client_work_state WHERE id = 1');
    return normalizeState(result.rows[0]?.payload);
  }

  async mutateState(update) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [168417533]);
      const result = await client.query('SELECT payload FROM client_work_state WHERE id = 1 FOR UPDATE');
      const next = normalizeState(await update(normalizeState(result.rows[0]?.payload)));
      await client.query('UPDATE client_work_state SET payload = $1::jsonb WHERE id = 1', [JSON.stringify(next)]);
      await client.query('COMMIT');
      return next;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  close() {
    return this.pool.end();
  }
}

export async function createStore({
  databaseDirectory = process.env.DATABASE_DIR || defaultDatabaseDirectory
} = {}) {
  const databaseUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!databaseUrl && process.env.VERCEL) {
    throw new Error('DATABASE_URL must be configured for Vercel deployments.');
  }
  if (!databaseUrl) return new JsonStore(databaseDirectory).initialize();

  const url = new URL(databaseUrl);
  const sslMode = url.searchParams.get('sslmode');
  const useSsl = Boolean(process.env.VERCEL) || process.env.DATABASE_SSL === 'true' || sslMode === 'require';
  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: useSsl ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' } : undefined,
    max: process.env.VERCEL ? 2 : 10,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000
  });
  return new PostgresStore(pool, databaseDirectory).initialize();
}
