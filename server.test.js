import assert from 'node:assert/strict';
import { scrypt } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';

const root = dirname(fileURLToPath(import.meta.url));
const scryptAsync = promisify(scrypt);

async function hashTestPassword(password) {
  const salt = '0123456789abcdef0123456789abcdef';
  const hash = await scryptAsync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `${salt}:${hash.toString('hex')}`;
}

async function startFakeSmtp(t) {
  const messages = [];
  const smtpServer = createServer(socket => {
    socket.setEncoding('utf8');
    socket.write('220 test.local ESMTP\r\n');
    let buffer = '';
    let dataMode = false;
    let messageLines = [];
    socket.on('data', chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (dataMode) {
          if (line === '.') {
            dataMode = false;
            messages.push(messageLines.join('\r\n'));
            socket.write('250 2.0.0 Message accepted\r\n');
          } else {
            messageLines.push(line.startsWith('..') ? line.slice(1) : line);
          }
        } else if (/^(EHLO|HELO)\b/i.test(line)) {
          socket.write('250-test.local\r\n250 SIZE 10485760\r\n');
        } else if (/^MAIL FROM:/i.test(line) || /^RCPT TO:/i.test(line)) {
          socket.write('250 2.1.0 Accepted\r\n');
        } else if (/^DATA$/i.test(line)) {
          dataMode = true;
          messageLines = [];
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (/^QUIT$/i.test(line)) {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        } else {
          socket.write('250 2.0.0 OK\r\n');
        }
      }
    });
  });
  await new Promise((resolve, reject) => {
    smtpServer.once('error', reject);
    smtpServer.listen(0, '127.0.0.1', resolve);
  });
  const { port } = smtpServer.address();
  t.after(() => new Promise(resolve => smtpServer.close(resolve)));
  return { messages, port };
}

async function unusedPort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function startServer(t, { users = [], adminRegistrationToken } = {}) {
  const database = await mkdtemp(join(tmpdir(), 'client-work-auth-'));
  await writeFile(join(database, 'tasks.json'), JSON.stringify([{ id: 'legacy', name: 'Existing project' }]));
  await writeFile(join(database, 'users.json'), JSON.stringify(users));
  const smtp = await startFakeSmtp(t);
  const port = await unusedPort();
  const env = {
    ...process.env,
    HOST: '0.0.0.0',
    PORT: String(port),
    DATABASE_DIR: database,
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.port),
    SMTP_USER: 'test-user',
    SMTP_PASS: 'test-password',
    SMTP_FROM: 'Client Work <no-reply@example.test>',
    SMTP_REQUIRE_TLS: 'false'
  };
  if (adminRegistrationToken) env.ADMIN_REGISTRATION_TOKEN = adminRegistrationToken;
  else delete env.ADMIN_REGISTRATION_TOKEN;
  const child = spawn(process.execPath, [join(root, 'server.js')], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  const origin = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child.exitCode !== null) throw new Error(`Test server exited unexpectedly: ${output}`);
    try {
      const response = await fetch(`${origin}/api/auth/me`);
      if (response.status === 401) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!ready) {
    child.kill();
    throw new Error(`Test server did not start: ${output}`);
  }

  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
    }
    await rm(database, { recursive: true, force: true });
  });

  async function api(path, { method = 'GET', cookie, body, originHeader } = {}) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers.Origin = originHeader || origin;
    }
    const response = await fetch(`${origin}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const json = await response.json();
    return { response, json };
  }

  async function register(username, email) {
    const { response, json } = await api('/api/auth/register', {
      method: 'POST',
      body: { username, email, password: 'a-secure-test-password' }
    });
    assert.equal(response.status, 201, JSON.stringify(json));
    const cookie = response.headers.get('set-cookie').split(';', 1)[0];
    return { user: json, cookie, setCookie: response.headers.get('set-cookie') };
  }

  return { api, database, register, smtp };
}

test('accounts keep projects private and server-enforce viewer/editor shares', async t => {
  const server = await startServer(t);

  const adminRegistrationStatus = await server.api('/api/auth/admin/registration-status');
  assert.deepEqual(adminRegistrationStatus.json, { enabled: false });
  const disabledAdminRegistration = await server.api('/api/auth/admin/register', {
    method: 'POST',
    body: {
      username: 'admin_attempt',
      name: 'Admin Attempt',
      email: 'admin-attempt@example.test',
      password: 'a-secure-attempt-password',
      setupToken: 'arbitrary'
    }
  });
  assert.equal(disabledAdminRegistration.response.status, 503);
  const unauthenticated = await server.api('/api/tasks');
  assert.equal(unauthenticated.response.status, 401);

  const owner = await server.register('owner_user', 'owner@example.test');
  assert.equal(owner.user.role, 'member');
  assert.equal(owner.user.email, 'owner@example.test');
  assert.match(owner.setCookie, /HttpOnly/);
  assert.match(owner.setCookie, /SameSite=Strict/);
  assert.equal('passwordHash' in owner.user, false);
  const credentials = JSON.parse(await readFile(join(server.database, 'users.json'), 'utf8'));
  assert.match(credentials[0].passwordHash, /^[a-f0-9]{32}:[a-f0-9]{128}$/);

  const login = await server.api('/api/auth/login', {
    method: 'POST',
    body: { username: 'owner_user', password: 'a-secure-test-password' }
  });
  assert.equal(login.response.status, 200);
  const loginCookie = login.response.headers.get('set-cookie').split(';', 1)[0];
  assert.equal((await server.api('/api/auth/me', { cookie: loginCookie })).json.username, 'owner_user');
  await server.api('/api/auth/logout', { method: 'POST', cookie: loginCookie });
  assert.equal((await server.api('/api/auth/me', { cookie: loginCookie })).response.status, 401);

  const initial = await server.api('/api/tasks', { cookie: owner.cookie });
  assert.equal(initial.response.status, 200, JSON.stringify(initial.json));
  assert.deepEqual(initial.json, []);

  const deniedAdminSignIn = await server.api('/api/auth/admin/login', {
    method: 'POST',
    body: { username: 'owner_user', password: 'a-secure-test-password' }
  });
  assert.equal(deniedAdminSignIn.response.status, 401);

  const member = await server.register('member_user', 'member@example.test');
  assert.equal(member.user.role, 'member');
  const privateList = await server.api('/api/tasks', { cookie: member.cookie });
  assert.deepEqual(privateList.json, []);

  const created = await server.api('/api/tasks/private-project', {
    method: 'PUT',
    cookie: owner.cookie,
    body: { id: 'private-project', name: 'Private project' }
  });
  assert.equal(created.response.status, 200);
  assert.equal(created.json.find(task => task.id === 'private-project').creatorName, owner.user.name);
  const unregistered = await server.api('/api/tasks/private-project/shares', {
    method: 'POST',
    cookie: owner.cookie,
    body: { email: 'not-registered@example.test', role: 'viewer' }
  });
  assert.equal(unregistered.response.status, 404);
  assert.match(unregistered.json.error, /ask them to register/i);

  const shared = await server.api('/api/tasks/private-project/shares', {
    method: 'POST',
    cookie: owner.cookie,
    body: { email: 'MEMBER@example.test', role: 'viewer' }
  });
  assert.equal(shared.response.status, 200);
  assert.equal(shared.json[0].username, 'member_user');
  const visible = await server.api('/api/tasks', { cookie: member.cookie });
  assert.deepEqual(visible.json.map(task => [task.id, task.accessRole]), [['private-project', 'viewer']]);
  assert.equal(visible.json[0].creatorName, owner.user.name);

  const deniedEdit = await server.api('/api/tasks/private-project', {
    method: 'PUT',
    cookie: member.cookie,
    body: { id: 'private-project', name: 'Tampered' }
  });
  assert.equal(deniedEdit.response.status, 403);
  const deniedDelete = await server.api('/api/tasks/private-project', {
    method: 'DELETE',
    cookie: member.cookie
  });
  assert.equal(deniedDelete.response.status, 404);

  await server.api('/api/tasks/private-project/shares', {
    method: 'POST',
    cookie: owner.cookie,
    body: { email: member.user.email, role: 'editor' }
  });
  const edited = await server.api('/api/tasks/private-project', {
    method: 'PUT',
    cookie: member.cookie,
    body: { id: 'private-project', name: 'Edited title', ownerId: member.user.id }
  });
  assert.equal(edited.response.status, 200);
  assert.equal(edited.json.find(task => task.id === 'private-project').accessRole, 'editor');

  const stored = JSON.parse(await readFile(join(server.database, 'tasks.json'), 'utf8'));
  const project = stored.find(task => task.id === 'private-project');
  assert.equal(project.name, 'Edited title');
  assert.equal(project.ownerId, owner.user.id);
  assert.equal('creatorName' in project, false);

  const removed = await server.api('/api/tasks/private-project/shares', {
    method: 'DELETE',
    cookie: owner.cookie,
    body: { userId: member.user.id }
  });
  assert.equal(removed.response.status, 200);
  assert.deepEqual((await server.api('/api/tasks', { cookie: member.cookie })).json, []);

  const crossOrigin = await server.api('/api/tasks/private-project', {
    method: 'PUT',
    cookie: owner.cookie,
    body: { id: 'private-project', name: 'Blocked' },
    originHeader: 'http://attacker.example'
  });
  assert.equal(crossOrigin.response.status, 403);

  const unknownRecovery = await server.api('/api/auth/recovery/request', {
    method: 'POST',
    body: { email: 'unknown@example.test' }
  });
  assert.equal(unknownRecovery.response.status, 200);
  assert.equal(server.smtp.messages.length, 0);

  const recoveryRequest = await server.api('/api/auth/recovery/request', {
    method: 'POST',
    body: { email: 'OWNER@example.test' }
  });
  assert.equal(recoveryRequest.response.status, 200);
  const sentMessage = server.smtp.messages[0];
  const code = /one-time verification code is (\d{6})/.exec(sentMessage)?.[1];
  assert.ok(code, 'SMTP message contains a six-digit recovery code');

  const wrongCode = await server.api('/api/auth/recovery/verify', {
    method: 'POST',
    body: { email: owner.user.email, code: code === '000000' ? '000001' : '000000' }
  });
  assert.equal(wrongCode.response.status, 400);
  const verified = await server.api('/api/auth/recovery/verify', {
    method: 'POST',
    body: { email: owner.user.email, code }
  });
  assert.equal(verified.response.status, 200);
  assert.equal(verified.json.username, owner.user.username);
  const reusedCode = await server.api('/api/auth/recovery/verify', {
    method: 'POST',
    body: { email: owner.user.email, code }
  });
  assert.equal(reusedCode.response.status, 400);

  const reset = await server.api('/api/auth/recovery/reset', {
    method: 'POST',
    body: { email: owner.user.email, resetToken: verified.json.resetToken, password: 'a-new-secure-password' }
  });
  assert.equal(reset.response.status, 200);
  const replay = await server.api('/api/auth/recovery/reset', {
    method: 'POST',
    body: { email: owner.user.email, resetToken: verified.json.resetToken, password: 'another-new-password' }
  });
  assert.equal(replay.response.status, 400);
  const oldPassword = await server.api('/api/auth/login', {
    method: 'POST',
    body: { username: owner.user.username, password: 'a-secure-test-password' }
  });
  assert.equal(oldPassword.response.status, 401);
  const newPassword = await server.api('/api/auth/login', {
    method: 'POST',
    body: { username: owner.user.username, password: 'a-new-secure-password' }
  });
  assert.equal(newPassword.response.status, 200);
  assert.equal((await server.api('/api/tasks', { cookie: owner.cookie })).response.status, 401);
});

test('admin has a separate sign-in and sees all projects while members see only owned or shared projects', async t => {
  const adminPassword = 'a-secure-admin-password';
  const server = await startServer(t, {
    users: [{
      id: 'admin-id',
      username: 'workspace_admin',
      name: 'Workspace Admin',
      email: 'admin@example.test',
      passwordHash: await hashTestPassword(adminPassword),
      role: 'admin',
      sessionVersion: 0
    }]
  });

  const normalSignIn = await server.api('/api/auth/login', {
    method: 'POST',
    body: { username: 'workspace_admin', password: adminPassword }
  });
  assert.equal(normalSignIn.response.status, 401);
  const adminSignIn = await server.api('/api/auth/admin/login', {
    method: 'POST',
    body: { username: 'workspace_admin', password: adminPassword }
  });
  assert.equal(adminSignIn.response.status, 200);
  const adminCookie = adminSignIn.response.headers.get('set-cookie').split(';', 1)[0];

  const owner = await server.register('project_owner', 'project-owner@example.test');
  assert.equal(owner.user.role, 'member');
  const project = await server.api('/api/tasks/member-project', {
    method: 'PUT',
    cookie: owner.cookie,
    body: { id: 'member-project', name: 'Member project', cat: 'Private category' }
  });
  assert.equal(project.response.status, 200);
  const ownerProjects = await server.api('/api/tasks', { cookie: owner.cookie });
  assert.deepEqual(ownerProjects.json.map(task => task.id), ['member-project']);
  assert.deepEqual([...new Set(ownerProjects.json.map(task => task.cat))], ['Private category']);

  const anotherMember = await server.register('another_member', 'another-member@example.test');
  const anotherProjects = await server.api('/api/tasks', { cookie: anotherMember.cookie });
  assert.deepEqual(anotherProjects.json, []);
  assert.deepEqual([...new Set(anotherProjects.json.map(task => task.cat))], []);

  const adminProjects = await server.api('/api/tasks', { cookie: adminCookie });
  assert.equal(adminProjects.response.status, 200);
  assert.deepEqual(
    adminProjects.json.map(task => [task.id, task.accessRole]).sort((a, b) => a[0].localeCompare(b[0])),
    [['legacy', 'owner'], ['member-project', 'viewer']]
  );
  assert.ok(adminProjects.json.some(task => task.cat === 'Private category'));

  const adminEdit = await server.api('/api/tasks/member-project', {
    method: 'PUT',
    cookie: adminCookie,
    body: { id: 'member-project', name: 'Admin edit' }
  });
  assert.equal(adminEdit.response.status, 403);
  const adminDelete = await server.api('/api/tasks/member-project', {
    method: 'DELETE',
    cookie: adminCookie
  });
  assert.equal(adminDelete.response.status, 404);
});

test('profile edits require the current password and invalidate earlier credentials', async t => {
  const server = await startServer(t);
  const owner = await server.register('profile_user', 'profile@example.test');
  const other = await server.register('another_user', 'another@example.test');

  const wrongPassword = await server.api('/api/auth/profile', {
    method: 'PUT',
    cookie: owner.cookie,
    body: {
      name: 'Updated Name',
      email: 'updated@example.test',
      currentPassword: 'wrong-password'
    }
  });
  assert.equal(wrongPassword.response.status, 401);

  const duplicateEmail = await server.api('/api/auth/profile', {
    method: 'PUT',
    cookie: owner.cookie,
    body: {
      name: 'Updated Name',
      email: other.user.email,
      currentPassword: 'a-secure-test-password'
    }
  });
  assert.equal(duplicateEmail.response.status, 409);

  const updated = await server.api('/api/auth/profile', {
    method: 'PUT',
    cookie: owner.cookie,
    body: {
      name: 'Updated Name',
      email: 'updated@example.test',
      currentPassword: 'a-secure-test-password',
      newPassword: 'a-new-profile-password'
    }
  });
  assert.equal(updated.response.status, 200, JSON.stringify(updated.json));
  assert.equal(updated.json.name, 'Updated Name');
  assert.equal(updated.json.email, 'updated@example.test');
  assert.equal((await server.api('/api/auth/me', { cookie: owner.cookie })).response.status, 401);
  const updatedCookie = updated.response.headers.get('set-cookie').split(';', 1)[0];
  assert.equal((await server.api('/api/auth/me', { cookie: updatedCookie })).json.name, 'Updated Name');

  const oldPassword = await server.api('/api/auth/login', {
    method: 'POST',
    body: { username: owner.user.username, password: 'a-secure-test-password' }
  });
  assert.equal(oldPassword.response.status, 401);
  const newPassword = await server.api('/api/auth/login', {
    method: 'POST',
    body: { username: owner.user.username, password: 'a-new-profile-password' }
  });
  assert.equal(newPassword.response.status, 200);
});

test('admin registration requires the private token and creates an admin-only login account', async t => {
  const registrationToken = 'test-admin-registration-token-with-enough-entropy';
  const server = await startServer(t, {
    adminRegistrationToken: registrationToken,
    users: [{
      id: 'existing-admin',
      username: 'existing_admin',
      name: 'Existing Admin',
      email: 'existing-admin@example.test',
      passwordHash: await hashTestPassword('a-secure-existing-admin-password'),
      role: 'admin',
      sessionVersion: 0
    }]
  });

  const status = await server.api('/api/auth/admin/registration-status');
  assert.deepEqual(status.json, { enabled: true });

  const invalidToken = await server.api('/api/auth/admin/register', {
    method: 'POST',
    body: {
      username: 'new_admin',
      name: 'New Admin',
      email: 'new-admin@example.test',
      password: 'a-secure-new-admin-password',
      setupToken: 'incorrect-token'
    }
  });
  assert.equal(invalidToken.response.status, 401);

  const registered = await server.api('/api/auth/admin/register', {
    method: 'POST',
    body: {
      username: 'new_admin',
      name: 'New Admin',
      email: 'new-admin@example.test',
      password: 'a-secure-new-admin-password',
      setupToken: registrationToken
    }
  });
  assert.equal(registered.response.status, 201, JSON.stringify(registered.json));
  assert.equal(registered.json.role, 'admin');

  const regularLogin = await server.api('/api/auth/login', {
    method: 'POST',
    body: { username: 'new_admin', password: 'a-secure-new-admin-password' }
  });
  assert.equal(regularLogin.response.status, 401);
  const adminLogin = await server.api('/api/auth/admin/login', {
    method: 'POST',
    body: { username: 'new_admin', password: 'a-secure-new-admin-password' }
  });
  assert.equal(adminLogin.response.status, 200);
});

test('admins can remove members, transfer their projects, revoke their access, and preserve other shares', async t => {
  const server = await startServer(t, {
    users: [{
      id: 'admin-id',
      username: 'workspace_admin',
      name: 'Workspace Admin',
      email: 'admin@example.test',
      passwordHash: await hashTestPassword('a-secure-admin-password'),
      role: 'admin',
      sessionVersion: 0
    }]
  });
  const adminLogin = await server.api('/api/auth/admin/login', {
    method: 'POST',
    body: { username: 'workspace_admin', password: 'a-secure-admin-password' }
  });
  const adminCookie = adminLogin.response.headers.get('set-cookie').split(';', 1)[0];
  const owner = await server.register('to_remove', 'remove@example.test');
  const collaborator = await server.register('collaborator', 'collaborator@example.test');

  await server.api('/api/tasks/member-project', {
    method: 'PUT',
    cookie: owner.cookie,
    body: { id: 'member-project', name: 'Member project', cat: 'Transferred category' }
  });
  await server.api('/api/tasks/member-project/shares', {
    method: 'POST',
    cookie: owner.cookie,
    body: { email: collaborator.user.email, role: 'viewer' }
  });
  await server.api('/api/tasks/collaborator-project', {
    method: 'PUT',
    cookie: collaborator.cookie,
    body: { id: 'collaborator-project', name: 'Collaborator project' }
  });
  await server.api('/api/tasks/collaborator-project/shares', {
    method: 'POST',
    cookie: collaborator.cookie,
    body: { email: owner.user.email, role: 'editor' }
  });

  const forbidden = await server.api('/api/admin/users', { cookie: owner.cookie });
  assert.equal(forbidden.response.status, 403);
  const users = await server.api('/api/admin/users', { cookie: adminCookie });
  assert.deepEqual(users.json.map(account => account.username).sort(), ['collaborator', 'to_remove']);
  assert.equal('passwordHash' in users.json[0], false);

  const removed = await server.api(`/api/admin/users/${encodeURIComponent(owner.user.id)}`, {
    method: 'DELETE',
    cookie: adminCookie
  });
  assert.equal(removed.response.status, 200, JSON.stringify(removed.json));
  assert.equal(removed.json.removedUser.username, 'to_remove');
  assert.equal(removed.json.projectsTransferred, 1);
  assert.equal(removed.json.sharesRevoked, 1);
  assert.equal((await server.api('/api/auth/me', { cookie: owner.cookie })).response.status, 401);

  const collaboratorProjects = await server.api('/api/tasks', { cookie: collaborator.cookie });
  assert.deepEqual(
    collaboratorProjects.json.map(task => [task.id, task.accessRole]).sort((a, b) => a[0].localeCompare(b[0])),
    [['collaborator-project', 'owner'], ['member-project', 'viewer']]
  );
  const adminProjects = await server.api('/api/tasks', { cookie: adminCookie });
  assert.equal(adminProjects.json.find(task => task.id === 'member-project').accessRole, 'owner');
  assert.deepEqual(
    (await server.api('/api/admin/users', { cookie: adminCookie })).json.map(account => account.username),
    ['collaborator']
  );

  const cannotRemoveAdmin = await server.api('/api/admin/users/admin-id', {
    method: 'DELETE',
    cookie: adminCookie
  });
  assert.equal(cannotRemoveAdmin.response.status, 404);
});
