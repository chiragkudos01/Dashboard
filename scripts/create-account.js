import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { createStore } from '../src/server/store.js';

const scryptAsync = promisify(scrypt);

function promptLine(question) {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => readline.question(question, answer => {
    readline.close();
    resolve(answer.trim());
  }));
}

function promptHidden(question) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    throw new Error('Run this command from an interactive terminal so the password can be entered privately.');
  }
  return new Promise((resolve, reject) => {
    let value = '';
    const input = process.stdin;
    const cleanup = () => {
      input.removeListener('data', onData);
      input.setRawMode(false);
      input.pause();
    };
    const onData = chunk => {
      for (const character of chunk.toString('utf8')) {
        if (character === '\u0003') {
          cleanup();
          process.stdout.write('\n');
          reject(new Error('Account setup cancelled.'));
          return;
        }
        if (character === '\r' || character === '\n') {
          cleanup();
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (character === '\u0008' || character === '\u007f') {
          value = value.slice(0, -1);
        } else if (character >= ' ') {
          value += character;
        }
      }
    };
    process.stdout.write(question);
    input.setRawMode(true);
    input.resume();
    input.on('data', onData);
  });
}

function validEmail(value) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = await scryptAsync(password, salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024
  });
  return `${salt}:${hash.toString('hex')}`;
}

const createAdmin = process.env.npm_lifecycle_event === 'create-admin';
const [rawUsername, rawEmail] = process.argv.slice(2);
const username = rawUsername?.trim().toLowerCase();
const email = rawEmail?.trim().toLowerCase();
if (!/^[a-z0-9._-]{3,32}$/.test(username || '') || !validEmail(email || '')) {
  console.error(`Usage: npm run ${createAdmin ? 'create-admin' : 'create-account'} -- <username> <email>`);
  process.exitCode = 1;
} else {
  const nameInput = await promptLine(`Display name (default ${username}): `);
  const name = nameInput || username;
  const password = await promptHidden('Password (12–128 characters, input hidden): ');
  const confirmation = await promptHidden('Confirm password (input hidden): ');
  if (!name || name.length > 100) {
    throw new Error('Display name must be between 1 and 100 characters.');
  }
  if (password.length < 12 || password.length > 128) {
    throw new Error('Password must be between 12 and 128 characters.');
  }
  if (password !== confirmation) throw new Error('Passwords do not match.');

  const store = await createStore();
  try {
    const passwordHash = await hashPassword(password);
    const userId = randomUUID();
    const state = await store.mutateState(current => {
      if (current.users.some(user => user.username === username)) {
        throw new Error(`Username "${username}" is already registered.`);
      }
      if (current.users.some(user => user.email === email)) {
        throw new Error('That email address is already registered.');
      }
      const role = createAdmin ? 'admin' : 'member';
      current.users.push({
        id: userId,
        username,
        name,
        email,
        passwordHash,
        role,
        sessionVersion: 0
      });
      if (role === 'admin') {
        current.tasks = current.tasks.map(task => task.ownerId ? task : { ...task, ownerId: userId });
      }
      return current;
    });
    const account = state.users.find(user => user.id === userId);
    console.log(`Created ${account.username} (${account.email}) as ${account.role}. Sign in at ${account.role === 'admin' ? '/admin' : '/'}.`);
  } finally {
    if (store.close) await store.close();
  }
}
