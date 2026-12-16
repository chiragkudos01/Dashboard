import { createHash, createHmac, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import nodemailer from 'nodemailer';

const scryptAsync = promisify(scrypt);
const sessionLifetime = 12 * 60 * 60 * 1000;
const recoveryCodeLifetime = 10 * 60 * 1000;
const resetTokenLifetime = 10 * 60 * 1000;
const adminRegistrationToken = process.env.ADMIN_REGISTRATION_TOKEN || '';
if (adminRegistrationToken && Buffer.byteLength(adminRegistrationToken) < 32) {
  throw new Error('ADMIN_REGISTRATION_TOKEN must contain at least 32 bytes.');
}
if (process.env.SESSION_SECRET && Buffer.byteLength(process.env.SESSION_SECRET) < 32) {
  throw new Error('SESSION_SECRET must contain at least 32 bytes.');
}
const sessionSecret = process.env.SESSION_SECRET || randomBytes(32).toString('hex');
if (process.env.VERCEL && !process.env.SESSION_SECRET) {
  throw new Error('SESSION_SECRET must be configured for Vercel deployments.');
}
const recoveryHmacKey = createHmac('sha256', sessionSecret).update('client-work:recovery-code').digest();

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function secretsMatch(candidate, expected) {
  if (typeof candidate !== 'string' || !expected) return false;
  const left = Buffer.from(candidate);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function validEmail(value) {
  return typeof value === 'string' && value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function validTask(task) {
  return task && typeof task === 'object' && !Array.isArray(task) &&
    typeof task.id === 'string' && task.id.length > 0;
}

function validTaskList(value) {
  return Array.isArray(value) && value.every(validTask) &&
    new Set(value.map(task => task.id)).size === value.length;
}

function sendJson(response, status, value, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers
  });
  response.end(JSON.stringify(value));
}

async function readJsonBody(request) {
  if (request.body !== undefined) {
    const body = request.body;
    if (typeof body !== 'string' && !Buffer.isBuffer(body)) {
      if (!body || typeof body !== 'object' || Buffer.byteLength(JSON.stringify(body)) > 5 * 1024 * 1024) {
        throw httpError('Request body must be valid JSON and stay within the 5 MB limit.', 400);
      }
      return body;
    }
    if (Buffer.byteLength(body) > 5 * 1024 * 1024) {
      throw httpError('Request body exceeds the 5 MB limit.', 413);
    }
    try {
      return JSON.parse(body.toString());
    } catch {
      throw httpError('Request body must be valid JSON.', 400);
    }
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 5 * 1024 * 1024) throw httpError('Request body exceeds the 5 MB limit.', 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw httpError('Request body must be valid JSON.', 400);
  }
}

function verifySameOrigin(request) {
  if (request.headers['sec-fetch-site'] === 'cross-site') {
    throw httpError('Cross-site requests are not allowed.', 403);
  }
  const origin = request.headers.origin;
  if (!origin) return;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    throw httpError('Request origin is invalid.', 403);
  }
  const expectedProtocol = String(request.headers['x-forwarded-proto'] || (process.env.VERCEL ? 'https' : 'http'))
    .split(',')[0].trim();
  if (parsed.host !== request.headers.host || parsed.protocol !== `${expectedProtocol}:`) {
    throw httpError('Cross-origin requests are not allowed.', 403);
  }
}

function cookieValue(request, name) {
  for (const part of (request.headers.cookie || '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return '';
}

function hmac(value) {
  return createHmac('sha256', sessionSecret).update(value).digest('base64url');
}

function issueSession(user, sessionId) {
  const payload = Buffer.from(JSON.stringify({
    sub: user.id,
    sv: user.sessionVersion || 0,
    jti: sessionId,
    exp: Date.now() + sessionLifetime
  })).toString('base64url');
  return `${payload}.${hmac(payload)}`;
}

function sessionClaims(request) {
  const token = cookieValue(request, 'sid');
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) return null;
  const expected = Buffer.from(hmac(payload));
  const supplied = Buffer.from(signature);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!claims.sub || !claims.jti || !Number.isFinite(claims.exp) || claims.exp <= Date.now()) return null;
  return claims;
}

async function currentUser(request, state) {
  const claims = sessionClaims(request);
  if (!claims) return null;
  const savedSession = state.security.sessions[claims.jti];
  if (!savedSession || savedSession.userId !== claims.sub ||
      savedSession.sessionVersion !== claims.sv || savedSession.expiresAt <= Date.now()) return null;
  const user = state.users.find(account => account.id === claims.sub);
  if (!user || (user.sessionVersion || 0) !== claims.sv) return null;
  return user;
}

async function setSession(response, user, store) {
  const sessionId = randomUUID();
  const expiresAt = Date.now() + sessionLifetime;
  await store.mutateState(state => {
    for (const [id, session] of Object.entries(state.security.sessions)) {
      if (session.expiresAt <= Date.now()) delete state.security.sessions[id];
    }
    state.security.sessions[sessionId] = {
      userId: user.id,
      sessionVersion: user.sessionVersion || 0,
      expiresAt
    };
    return state;
  });
  const token = issueSession(user, sessionId);
  const secure = Boolean(process.env.VERCEL) || process.env.COOKIE_SECURE === 'true';
  response.setHeader('Set-Cookie',
    `sid=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionLifetime / 1000}${secure ? '; Secure' : ''}`);
}

function clearSession(response) {
  const secure = Boolean(process.env.VERCEL) || process.env.COOKIE_SECURE === 'true';
  response.setHeader('Set-Cookie',
    `sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`);
}

function safeUser(user) {
  return {
    id: user.id,
    username: user.username,
    name: user.name || user.username,
    email: user.email || '',
    role: user.role
  };
}

function accessRole(task, user, state) {
  if (task.ownerId === user.id) return 'owner';
  const sharedRole = state.shares[task.id]?.find(share => share.userId === user.id)?.role;
  return sharedRole || (user.role === 'admin' ? 'viewer' : null);
}

function tasksForUser(user, state) {
  return state.tasks.flatMap(task => {
    const role = accessRole(task, user, state);
    if (!role) return [];
    const owner = state.users.find(account => account.id === task.ownerId);
    return [{
      ...task,
      creatorName: owner?.name || owner?.username || 'Unknown user',
      accessRole: role
    }];
  });
}

function sharesForOwner(taskId, state) {
  return (state.shares[taskId] || []).map(share => {
    const user = state.users.find(account => account.id === share.userId);
    return { userId: share.userId, username: user?.username || '', name: user?.name || user?.username || '', role: share.role };
  });
}

function cleanTask(task, ownerId) {
  const { ownerId: _ownerId, accessRole: _accessRole, creatorName: _creatorName, ...data } = task;
  return { ...data, ownerId };
}

function recoveryDigest(email, userId, code) {
  return createHmac('sha256', recoveryHmacKey).update(`${email}:${userId}:${code}`).digest('hex');
}

function digestsMatch(left, right) {
  const expected = Buffer.from(left, 'hex');
  const supplied = Buffer.from(right, 'hex');
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

function resetTokenDigest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function smtpSettings() {
  const host = process.env.SMTP_HOST?.trim();
  const username = process.env.SMTP_USER?.trim();
  const password = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM?.trim();
  const port = Number(process.env.SMTP_PORT || 587);
  if (!host || !username || !password || !from || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw httpError('Email recovery is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, and SMTP_FROM.', 503);
  }
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  return {
    host,
    port,
    secure,
    requireTLS: !secure && process.env.SMTP_REQUIRE_TLS !== 'false',
    auth: { user: username, pass: password },
    from
  };
}

async function sendRecoveryEmail(settings, email, code) {
  const { from, ...transportSettings } = settings;
  const transport = nodemailer.createTransport({
    ...transportSettings,
    tls: { minVersion: 'TLSv1.2' }
  });
  try {
    await transport.sendMail({
      from,
      to: email,
      subject: 'Your Client Work verification code',
      text: `Your one-time verification code is ${code}. It expires in 10 minutes. If you did not request this code, you can ignore this email.`,
      html: `<p>Your one-time verification code is:</p><p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p><p>It expires in 10 minutes. If you did not request this code, you can ignore this email.</p>`
    });
  } finally {
    transport.close();
  }
}

function consumeLimit(state, key, maxCount, interval, message) {
  const attempts = state.security.loginAttempts;
  const active = (attempts[key] || []).filter(time => Date.now() - time < interval);
  if (active.length >= maxCount) throw httpError(message, 429);
  active.push(Date.now());
  attempts[key] = active;
}

function consumeRecoveryLimit(state, collection, identifier, maxCount, interval, message) {
  const limits = state.security[collection];
  const active = (limits[identifier] || []).filter(time => Date.now() - time < interval);
  if (active.length >= maxCount) throw httpError(message, 429);
  active.push(Date.now());
  limits[identifier] = active;
}

function pruneRecoveryState(state) {
  const now = Date.now();
  for (const [email, challenge] of Object.entries(state.security.recoveryCodes)) {
    if (challenge.expiresAt <= now) delete state.security.recoveryCodes[email];
  }
  for (const [digest, token] of Object.entries(state.security.resetTokens)) {
    if (token.expiresAt <= now || token.used) delete state.security.resetTokens[digest];
  }
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

async function passwordHash(password) {
  const salt = randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `${salt}:${derived.toString('hex')}`;
}

async function passwordMatches(password, storedHash) {
  const [salt, expectedHex] = storedHash.split(':');
  const actual = await scryptAsync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(actual, Buffer.from(expectedHex, 'hex'));
}

async function mutate(store, update) {
  const next = await store.mutateState(update);
  return next;
}

export async function handleApiRequest(request, response, store) {
  const url = new URL(request.url, 'http://localhost');
  if (!url.pathname.startsWith('/api/')) return false;

  try {
    let state = await store.readState();
    const changeState = async update => {
      state = await mutate(store, update);
      return state;
    };

    if (url.pathname === '/api/auth/me' && request.method === 'GET') {
      const user = await currentUser(request, state);
      if (!user) {
        sendJson(response, 401, { error: 'Sign in to continue.' });
        return true;
      }
      sendJson(response, 200, safeUser(user));
      return true;
    }

    if (url.pathname === '/api/auth/admin/registration-status' && request.method === 'GET') {
      sendJson(response, 200, { enabled: Boolean(adminRegistrationToken) });
      return true;
    }

    const adminRegistration = url.pathname === '/api/auth/admin/register';
    if ((url.pathname === '/api/auth/register' || adminRegistration) && request.method === 'POST') {
      verifySameOrigin(request);
      if (adminRegistration && !adminRegistrationToken) {
        throw httpError('Admin registration is disabled. Configure ADMIN_REGISTRATION_TOKEN to enable it.', 503);
      }
      const body = await readJsonBody(request);
      const username = typeof body?.username === 'string' ? body.username.trim().toLowerCase() : '';
      const email = normalizeEmail(body?.email);
      const name = typeof body?.name === 'string' ? body.name.trim() : username;
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
        throw httpError('Username must be 3–32 characters using letters, numbers, dots, underscores, or hyphens.', 400);
      }
      if (!validEmail(email)) throw httpError('Enter a valid email address.', 400);
      if (!name || name.length > 100) throw httpError('Name must be between 1 and 100 characters.', 400);
      if (password.length < 12 || password.length > 128) {
        throw httpError('Password must be between 12 and 128 characters.', 400);
      }
      await changeState(current => {
        const key = request.socket.remoteAddress || 'local';
        consumeLimit(current, key, 10, 15 * 60 * 1000, 'Too many registration or sign-in attempts. Try again in 15 minutes.');
        return current;
      });
      if (adminRegistration && !secretsMatch(body?.setupToken, adminRegistrationToken)) {
        throw httpError('The admin registration token is invalid.', 401);
      }
      const hashed = await passwordHash(password);
      const userId = randomUUID();
      await changeState(current => {
        if (current.users.some(existing => existing.username === username)) {
          throw httpError('That username is already registered.', 409);
        }
        if (current.users.some(existing => existing.email === email)) {
          throw httpError('That email address is already registered.', 409);
        }
        current.users.push({
          id: userId,
          username,
          name,
          email,
          passwordHash: hashed,
          role: adminRegistration ? 'admin' : 'member',
          sessionVersion: 0
        });
        if (adminRegistration) {
          current.tasks = current.tasks.map(task => task.ownerId ? task : { ...task, ownerId: userId });
        }
        return current;
      });
      const user = state.users.find(account => account.id === userId);
      await changeState(current => {
        delete current.security.loginAttempts[request.socket.remoteAddress || 'local'];
        return current;
      });
      await setSession(response, user, store);
      sendJson(response, 201, safeUser(user));
      return true;
    }

    if ((url.pathname === '/api/auth/login' || url.pathname === '/api/auth/admin/login') &&
        request.method === 'POST') {
      verifySameOrigin(request);
      const adminLogin = url.pathname === '/api/auth/admin/login';
      const body = await readJsonBody(request);
      const username = typeof body?.username === 'string' ? body.username.trim().toLowerCase() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      const address = request.socket.remoteAddress || 'local';
      await changeState(current => {
        consumeLimit(current, address, 10, 15 * 60 * 1000, 'Too many registration or sign-in attempts. Try again in 15 minutes.');
        return current;
      });
      const user = state.users.find(account => account.username === username);
      const validPassword = user
        ? await passwordMatches(password, user.passwordHash)
        : await passwordMatches(password, '0123456789abcdef0123456789abcdef:' + '0'.repeat(128));
      if (!user || !validPassword || (adminLogin ? user.role !== 'admin' : user.role === 'admin')) {
        throw httpError('Invalid username or password.', 401);
      }
      await changeState(current => {
        delete current.security.loginAttempts[address];
        return current;
      });
      await setSession(response, user, store);
      sendJson(response, 200, safeUser(user));
      return true;
    }

    if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
      verifySameOrigin(request);
      const user = await currentUser(request, state);
      if (user) {
        const claims = sessionClaims(request);
        await changeState(current => {
          if (claims) delete current.security.sessions[claims.jti];
          return current;
        });
      }
      clearSession(response);
      sendJson(response, 200, { ok: true });
      return true;
    }

    if (url.pathname === '/api/auth/profile' && request.method === 'PUT') {
      verifySameOrigin(request);
      const user = await currentUser(request, state);
      if (!user) throw httpError('Sign in to continue.', 401);
      const body = await readJsonBody(request);
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      const email = normalizeEmail(body?.email);
      const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
      const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';
      if (!name || name.length > 100) throw httpError('Name must be between 1 and 100 characters.', 400);
      if (!validEmail(email)) throw httpError('Enter a valid email address.', 400);
      if (!currentPassword || !(await passwordMatches(currentPassword, user.passwordHash))) {
        throw httpError('Current password is incorrect.', 401);
      }
      if (newPassword && (newPassword.length < 12 || newPassword.length > 128)) {
        throw httpError('New password must be between 12 and 128 characters.', 400);
      }
      const updatedPassword = newPassword ? await passwordHash(newPassword) : user.passwordHash;
      await changeState(current => {
        const account = current.users.find(existing => existing.id === user.id);
        if (!account || account.sessionVersion !== user.sessionVersion) {
          throw httpError('Your account changed in another session. Sign in again.', 409);
        }
        if (current.users.some(existing => existing.id !== user.id && existing.email === email)) {
          throw httpError('That email address is already registered.', 409);
        }
        account.name = name;
        account.email = email;
        account.passwordHash = updatedPassword;
        account.sessionVersion = (account.sessionVersion || 0) + 1;
        for (const [id, session] of Object.entries(current.security.sessions)) {
          if (session.userId === account.id) delete current.security.sessions[id];
        }
        return current;
      });
      const updated = state.users.find(account => account.id === user.id);
      await setSession(response, updated, store);
      sendJson(response, 200, safeUser(updated));
      return true;
    }

    if (url.pathname === '/api/auth/recovery/request' && request.method === 'POST') {
      verifySameOrigin(request);
      const body = await readJsonBody(request);
      const email = normalizeEmail(body?.email);
      if (!validEmail(email)) throw httpError('Enter a valid email address.', 400);
      const mailSettings = smtpSettings();
      const address = request.socket.remoteAddress || 'local';
      await changeState(current => {
        pruneRecoveryState(current);
        consumeRecoveryLimit(current, 'recoveryRequestsByIp', address, 10, 15 * 60 * 1000, 'Too many recovery requests. Try again later.');
        consumeRecoveryLimit(current, 'recoveryRequestsByEmail', email, 3, 60 * 60 * 1000, 'Too many codes were requested for this email. Try again later.');
        return current;
      });
      const user = state.users.find(account => account.email === email);
      if (user) {
        const code = String(randomInt(0, 1000000)).padStart(6, '0');
        const requestId = randomUUID();
        await changeState(current => {
          current.security.recoveryCodes[email] = {
            userId: user.id,
            digest: recoveryDigest(email, user.id, code),
            requestId,
            attempts: 0,
            expiresAt: Date.now() + recoveryCodeLifetime
          };
          return current;
        });
        try {
          await sendRecoveryEmail(mailSettings, email, code);
        } catch (error) {
          await changeState(current => {
            if (current.security.recoveryCodes[email]?.requestId === requestId) {
              delete current.security.recoveryCodes[email];
            }
            return current;
          });
          if (error.status) throw error;
          console.error('Recovery email delivery failed:', error.message);
          throw httpError('The verification email could not be sent. Check the SMTP configuration and try again.', 503);
        }
      }
      sendJson(response, 200, { message: 'If an account exists for this email, a verification code has been sent.' });
      return true;
    }

    if (url.pathname === '/api/auth/recovery/verify' && request.method === 'POST') {
      verifySameOrigin(request);
      const body = await readJsonBody(request);
      const email = normalizeEmail(body?.email);
      const code = typeof body?.code === 'string' ? body.code.trim() : '';
      if (!validEmail(email) || !/^\d{6}$/.test(code)) {
        throw httpError('The verification code is invalid or expired.', 400);
      }
      pruneRecoveryState(state);
      const challenge = state.security.recoveryCodes[email];
      if (!challenge || challenge.expiresAt <= Date.now() || challenge.attempts >= 5) {
        throw httpError('The verification code is invalid or expired.', 400);
      }
      if (!digestsMatch(recoveryDigest(email, challenge.userId, code), challenge.digest)) {
        await changeState(current => {
          const saved = current.security.recoveryCodes[email];
          if (saved?.requestId === challenge.requestId) {
            saved.attempts++;
            if (saved.attempts >= 5) delete current.security.recoveryCodes[email];
          }
          return current;
        });
        throw httpError('The verification code is invalid or expired.', 400);
      }
      const resetToken = randomBytes(32).toString('base64url');
      const digest = resetTokenDigest(resetToken);
      let verifiedUser;
      await changeState(current => {
        const saved = current.security.recoveryCodes[email];
        const user = current.users.find(account => account.id === challenge.userId && account.email === email);
        if (!saved || saved.requestId !== challenge.requestId || !user) {
          throw httpError('The verification code is invalid or expired.', 400);
        }
        delete current.security.recoveryCodes[email];
        current.security.resetTokens[digest] = {
          userId: user.id,
          email,
          expiresAt: Date.now() + resetTokenLifetime,
          used: false
        };
        verifiedUser = user;
        return current;
      });
      sendJson(response, 200, { username: verifiedUser.username, resetToken });
      return true;
    }

    if (url.pathname === '/api/auth/recovery/reset' && request.method === 'POST') {
      verifySameOrigin(request);
      const body = await readJsonBody(request);
      const email = normalizeEmail(body?.email);
      const resetToken = typeof body?.resetToken === 'string' ? body.resetToken : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      if (password.length < 12 || password.length > 128) {
        throw httpError('Password must be between 12 and 128 characters.', 400);
      }
      const digest = resetTokenDigest(resetToken);
      const hashed = await passwordHash(password);
      let recoveredUser;
      await changeState(current => {
        pruneRecoveryState(current);
        const challenge = current.security.resetTokens[digest];
        if (!validEmail(email) || !challenge || challenge.used || challenge.expiresAt <= Date.now() ||
            challenge.email !== email) {
          throw httpError('The reset session is invalid or expired. Request a new verification code.', 400);
        }
        const user = current.users.find(account => account.id === challenge.userId && account.email === email);
        if (!user) {
          delete current.security.resetTokens[digest];
          throw httpError('The reset session is invalid or expired. Request a new verification code.', 400);
        }
        user.passwordHash = hashed;
        user.sessionVersion = (user.sessionVersion || 0) + 1;
        for (const [id, session] of Object.entries(current.security.sessions)) {
          if (session.userId === user.id) delete current.security.sessions[id];
        }
        delete current.security.resetTokens[digest];
        recoveredUser = user;
        return current;
      });
      sendJson(response, 200, { username: recoveredUser.username, message: 'Password updated. Sign in with your new password.' });
      return true;
    }

    if (url.pathname.startsWith('/api/auth/')) {
      sendJson(response, 404, { error: 'API route not found.' });
      return true;
    }

    const user = await currentUser(request, state);
    if (!user) throw httpError('Sign in to continue.', 401);

    if (url.pathname === '/api/admin/users') {
      if (user.role !== 'admin') throw httpError('Administrator access is required.', 403);
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'Method not allowed.' });
        return true;
      }
      sendJson(response, 200, state.users.filter(account => account.role === 'member').map(safeUser));
      return true;
    }

    const memberMatch = /^\/api\/admin\/users\/([^/]+)$/.exec(url.pathname);
    if (memberMatch) {
      if (user.role !== 'admin') throw httpError('Administrator access is required.', 403);
      if (request.method !== 'DELETE') {
        sendJson(response, 405, { error: 'Method not allowed.' });
        return true;
      }
      verifySameOrigin(request);
      let memberId;
      try {
        memberId = decodeURIComponent(memberMatch[1]);
      } catch {
        throw httpError('User ID is not valid URL encoding.', 400);
      }
      let removedUser;
      let projectsTransferred = 0;
      let sharesRevoked = 0;
      await changeState(current => {
        const admin = current.users.find(account => account.id === user.id && account.role === 'admin');
        const member = current.users.find(account => account.id === memberId && account.role === 'member');
        if (!admin) throw httpError('Administrator access is required.', 403);
        if (!member) throw httpError('Member account not found.', 404);
        removedUser = safeUser(member);
        current.tasks = current.tasks.map(task => {
          if (task.ownerId !== member.id) return task;
          projectsTransferred++;
          return { ...task, ownerId: admin.id };
        });
        for (const [projectId, grants] of Object.entries(current.shares)) {
          const remaining = grants.filter(grant => grant.userId !== member.id);
          sharesRevoked += grants.length - remaining.length;
          if (remaining.length) current.shares[projectId] = remaining;
          else delete current.shares[projectId];
        }
        for (const [sessionId, session] of Object.entries(current.security.sessions)) {
          if (session.userId === member.id) delete current.security.sessions[sessionId];
        }
        for (const [email, challenge] of Object.entries(current.security.recoveryCodes)) {
          if (challenge.userId === member.id) delete current.security.recoveryCodes[email];
        }
        for (const [digest, token] of Object.entries(current.security.resetTokens)) {
          if (token.userId === member.id) delete current.security.resetTokens[digest];
        }
        current.users = current.users.filter(account => account.id !== member.id);
        return current;
      });
      sendJson(response, 200, { removedUser, projectsTransferred, sharesRevoked });
      return true;
    }

    if (url.pathname === '/api/tasks' && request.method === 'GET') {
      if (state.users.find(account => account.role === 'admin') && state.tasks.some(task => !task.ownerId)) {
        await changeState(current => {
          const admin = current.users.find(account => account.role === 'admin');
          if (admin) current.tasks = current.tasks.map(task => task.ownerId ? task : { ...task, ownerId: admin.id });
          return current;
        });
      }
      sendJson(response, 200, tasksForUser(user, state));
      return true;
    }

    if (url.pathname === '/api/tasks/import' && request.method === 'POST') {
      verifySameOrigin(request);
      const body = await readJsonBody(request);
      if (!validTaskList(body)) throw httpError('Tasks must be an array with unique string IDs.', 400);
      await changeState(current => {
        const ids = new Set(current.tasks.map(task => task.id));
        current.tasks.push(...body.filter(task => !ids.has(task.id)).map(task => cleanTask(task, user.id)));
        return current;
      });
      sendJson(response, 200, tasksForUser(user, state));
      return true;
    }

    const match = /^\/api\/tasks\/([^/]+)(\/shares)?$/.exec(url.pathname);
    if (!match) {
      sendJson(response, 404, { error: 'API route not found.' });
      return true;
    }

    let taskId;
    try {
      taskId = decodeURIComponent(match[1]);
    } catch {
      throw httpError('Task ID is not valid URL encoding.', 400);
    }
    const isSharesRoute = Boolean(match[2]);
    const existing = state.tasks.find(task => task.id === taskId);

    if (isSharesRoute) {
      if (!existing || existing.ownerId !== user.id) throw httpError('Project not found or you do not own it.', 404);
      if (request.method === 'GET') {
        sendJson(response, 200, sharesForOwner(taskId, state));
        return true;
      }
      if (request.method === 'POST') {
        verifySameOrigin(request);
        const body = await readJsonBody(request);
        const email = normalizeEmail(body?.email);
        const role = body?.role;
        if (!validEmail(email) || !['viewer', 'editor'].includes(role)) {
          throw httpError('Enter a valid email address and choose Viewer or Editor access.', 400);
        }
        let recipient;
        await changeState(current => {
          const project = current.tasks.find(task => task.id === taskId);
          if (!project || project.ownerId !== user.id) throw httpError('Project not found or you do not own it.', 404);
          recipient = current.users.find(account => account.email === email);
          if (!recipient) {
            throw httpError('No account is registered with that email. Ask them to register using this email, then try sharing again.', 404);
          }
          if (recipient.id === user.id) throw httpError('You already own this project.', 400);
          const currentShares = current.shares[taskId] || [];
          current.shares[taskId] = [
            ...currentShares.filter(share => share.userId !== recipient.id),
            { userId: recipient.id, role }
          ];
          return current;
        });
        sendJson(response, 200, sharesForOwner(taskId, state));
        return true;
      }
      if (request.method === 'DELETE') {
        verifySameOrigin(request);
        const body = await readJsonBody(request);
        if (typeof body?.userId !== 'string') throw httpError('A shared account ID is required.', 400);
        await changeState(current => {
          const project = current.tasks.find(task => task.id === taskId);
          if (!project || project.ownerId !== user.id) throw httpError('Project not found or you do not own it.', 404);
          const currentShares = current.shares[taskId] || [];
          if (!currentShares.some(share => share.userId === body.userId)) {
            throw httpError('That account does not have access to this project.', 404);
          }
          current.shares[taskId] = currentShares.filter(share => share.userId !== body.userId);
          return current;
        });
        sendJson(response, 200, sharesForOwner(taskId, state));
        return true;
      }
      sendJson(response, 405, { error: 'Method not allowed.' });
      return true;
    }

    if (request.method === 'PUT') {
      verifySameOrigin(request);
      const body = await readJsonBody(request);
      if (!validTask(body) || body.id !== taskId) throw httpError('Task body must have an ID matching the URL.', 400);
      await changeState(current => {
        const index = current.tasks.findIndex(task => task.id === taskId);
        if (index === -1) {
          current.tasks.push(cleanTask(body, user.id));
          return current;
        }
        const task = current.tasks[index];
        const role = accessRole(task, user, current);
        if (!role) throw httpError('Project not found.', 404);
        if (role === 'viewer') throw httpError('Viewer access does not allow changes.', 403);
        current.tasks[index] = cleanTask(body, task.ownerId);
        return current;
      });
      sendJson(response, 200, tasksForUser(user, state));
      return true;
    }

    if (request.method === 'DELETE') {
      verifySameOrigin(request);
      await changeState(current => {
        const task = current.tasks.find(item => item.id === taskId);
        if (!task || task.ownerId !== user.id) throw httpError('Project not found or you do not own it.', 404);
        current.tasks = current.tasks.filter(item => item.id !== taskId);
        delete current.shares[taskId];
        return current;
      });
      sendJson(response, 200, tasksForUser(user, state));
      return true;
    }

    sendJson(response, 405, { error: 'Method not allowed.' });
    return true;
  } catch (error) {
    if (!error.status) console.error('API request failed:', error);
    sendJson(response, error.status || 500, { error: error.status ? error.message : 'Internal server error.' });
    return true;
  }
}
