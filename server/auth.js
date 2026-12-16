import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError, readJson, sendJson } from './http.js';

const day = 24 * 60 * 60 * 1000;
const sessionLifetime = 14 * day;
const inviteLifetime = 7 * day;
const cookieName = 'airchord_session';
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const hashPassword = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 2, maxmem: 48 * 1024 * 1024 };
const rateWindow = 15 * 60 * 1000;
const maximumRateEntries = 10_000;

function digest(token) {
  return createHash('sha256').update(token, 'utf8').digest();
}

function emailAddress(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'Saisissez une adresse e-mail valide.');
  const email = value.trim().toLowerCase();
  if (Buffer.byteLength(email) > 254 || !/^[^\s@\p{Cc}]+@[^\s@.\p{Cc}]+(?:\.[^\s@.\p{Cc}]+)+$/u.test(email)) {
    throw new HttpError(400, 'Saisissez une adresse e-mail valide.');
  }
  return email;
}

function accountDetails(body) {
  const email = emailAddress(body.email);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 72 || /\p{Cc}/u.test(name)) {
    throw new HttpError(400, 'Saisissez un nom de 1 à 72 caractères.');
  }
  if (typeof body.password !== 'string' || body.password.length < 10 || Buffer.byteLength(body.password) > 256) {
    throw new HttpError(400, 'Le mot de passe doit contenir au moins 10 caractères et tenir dans 256 octets.');
  }
  return { email, name, password: body.password };
}

function publicUser(row) {
  if (!row) return null;
  const { id, name, email, role } = row;
  return { id, name, email, role };
}

function publicInvite(row) {
  return {
    id: row.id,
    createdAt: new Date(row.created_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at).toISOString(),
    useCount: row.use_count,
  };
}

function sessionToken(req) {
  const values = (req.headers.cookie ?? '').split(';')
    .map((value) => value.trim())
    .filter((value) => value.startsWith(`${cookieName}=`));
  if (values.length !== 1) return null;
  const token = values[0].slice(cookieName.length + 1);
  return tokenPattern.test(token) ? token : null;
}

function writeTransaction(db, callback) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function createAuth(db, { setupToken, secureCookies = process.env.NODE_ENV === 'production' } = {}) {
  const setupDigest = typeof setupToken === 'string' && setupToken.length >= 24 ? digest(setupToken) : null;
  const dummySalt = randomBytes(16);
  const dummyPassword = randomBytes(64);
  const limits = new Map();
  let nextSweep = 0;
  let hashesInFlight = 0;

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL COLLATE NOCASE UNIQUE,
      role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
      password_salt BLOB NOT NULL,
      password_hash BLOB NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS auth_single_admin ON users(role) WHERE role = 'admin';
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash BLOB PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auth_sessions_expiry ON auth_sessions(expires_at);
    CREATE TABLE IF NOT EXISTS auth_invites (
      id TEXT PRIMARY KEY,
      token_hash BLOB NOT NULL UNIQUE,
      created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER,
      use_count INTEGER NOT NULL DEFAULT 0
    );
  `);

  const hasAccount = db.prepare('SELECT 1 FROM users LIMIT 1');
  const findUser = db.prepare('SELECT id, name, email, role, password_salt, password_hash FROM users WHERE email = ?');
  const insertUser = db.prepare(`
    INSERT INTO users (id, name, email, role, password_salt, password_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const allUsers = db.prepare('SELECT id, name, email, role FROM users ORDER BY created_at, id');
  const findSession = db.prepare(`
    SELECT users.id, users.name, users.email, users.role FROM auth_sessions
    JOIN users ON users.id = auth_sessions.user_id
    WHERE auth_sessions.token_hash = ? AND auth_sessions.expires_at > ?
  `);
  const removeSession = db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?');
  const clearExpiredSessions = db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?');
  const insertSession = db.prepare('INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)');
  const findInvite = db.prepare(`
    SELECT id FROM auth_invites WHERE token_hash = ? AND expires_at > ? AND revoked_at IS NULL
  `);
  const insertInvite = db.prepare(`
    INSERT INTO auth_invites (id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)
  `);
  const useInvite = db.prepare('UPDATE auth_invites SET use_count = use_count + 1 WHERE id = ?');
  const allInvites = db.prepare('SELECT id, created_at, expires_at, revoked_at, use_count FROM auth_invites ORDER BY created_at DESC');
  const revokeInvite = db.prepare('UPDATE auth_invites SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?');

  function getUser(req) {
    const token = sessionToken(req);
    return token ? publicUser(findSession.get(digest(token), Date.now())) : null;
  }

  function requireAdmin(req) {
    const user = getUser(req);
    if (!user) throw new HttpError(401, 'Connectez-vous pour continuer.');
    if (user.role !== 'admin') throw new HttpError(403, 'Cette action est réservée au compte maître.');
    return user;
  }

  function setupAvailable() {
    return Boolean(setupDigest && !hasAccount.get());
  }

  function cookie(req, token, maxAge) {
    const secure = secureCookies || req.socket.encrypted;
    return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  }

  function saveSession(req, userId, now) {
    const oldToken = sessionToken(req);
    if (oldToken) removeSession.run(digest(oldToken));
    clearExpiredSessions.run(now);
    const token = randomBytes(32).toString('base64url');
    insertSession.run(digest(token), userId, now + sessionLifetime);
    return token;
  }

  function sendSession(req, res, status, user, token) {
    sendJson(res, status, { user }, { 'Set-Cookie': cookie(req, token, sessionLifetime / 1000) });
  }

  function checkAttempts(req, action, accountKey) {
    const now = Date.now();
    if (now >= nextSweep) {
      for (const [key, limit] of limits) if (limit.until <= now) limits.delete(key);
      nextSweep = now + 60 * 1000;
    }

    const address = req.socket.remoteAddress || 'unknown';
    const ipKey = `${action}:ip:${address}`;
    const principalKey = `${action}:account:${accountKey}`;
    const ipLimit = limits.get(ipKey);
    const principalLimit = limits.get(principalKey);
    const ipCount = ipLimit?.until > now ? ipLimit.count : 0;
    const principalCount = principalLimit?.until > now ? principalLimit.count : 0;

    if (ipCount >= 50 || principalCount >= 10 || limits.size >= maximumRateEntries) {
      throw new HttpError(429, 'Trop de tentatives. Réessayez dans quelques minutes.', 'AUTH_RATE_LIMIT');
    }

    limits.set(ipKey, { count: ipCount + 1, until: ipCount ? ipLimit.until : now + rateWindow });
    limits.set(principalKey, { count: principalCount + 1, until: principalCount ? principalLimit.until : now + rateWindow });
    return principalKey;
  }

  async function derivePassword(password, salt) {
    if (hashesInFlight >= 8) throw new HttpError(429, 'Trop de demandes en cours. Réessayez dans un instant.', 'AUTH_RATE_LIMIT');
    hashesInFlight += 1;
    try {
      return await hashPassword(password, salt, 64, scryptOptions);
    } finally {
      hashesInFlight -= 1;
    }
  }

  function checkInvite(token, now) {
    const invite = typeof token === 'string' && tokenPattern.test(token) ? findInvite.get(digest(token), now) : null;
    if (!invite) throw new HttpError(403, 'Ce lien d’invitation est invalide, expiré ou révoqué.', 'INVITE_INVALID');
    return invite;
  }

  async function createAccount(req, res, setup) {
    const body = await readJson(req, 4096);
    const { email, name, password } = accountDetails(body);
    const action = setup ? 'setup' : 'register';
    const principalKey = checkAttempts(req, action, email);

    if (setup) {
      if (!setupAvailable()) throw new HttpError(409, 'La configuration du compte maître est indisponible.', 'SETUP_UNAVAILABLE');
      const suppliedToken = typeof body.token === 'string' ? body.token : '';
      if (!timingSafeEqual(digest(suppliedToken), setupDigest)) {
        throw new HttpError(403, 'Le code de configuration est invalide.', 'SETUP_TOKEN_INVALID');
      }
    } else {
      checkInvite(body.token, Date.now());
    }

    const id = randomUUID();
    const role = setup ? 'admin' : 'member';
    const salt = randomBytes(16);
    const passwordHash = await derivePassword(password, salt);
    const token = writeTransaction(db, () => {
      const now = Date.now();
      if (setup && !setupAvailable()) {
        throw new HttpError(409, 'Le compte maître est déjà configuré.', 'SETUP_UNAVAILABLE');
      }
      const invite = setup ? null : checkInvite(body.token, now);
      if (findUser.get(email)) throw new HttpError(409, 'Cette adresse e-mail est déjà utilisée.', 'EMAIL_TAKEN');
      insertUser.run(id, name, email, role, salt, passwordHash, now);
      if (invite) useInvite.run(invite.id);
      return saveSession(req, id, now);
    });

    limits.delete(principalKey);
    sendSession(req, res, 201, { id, name, email, role }, token);
  }

  async function login(req, res) {
    const body = await readJson(req, 4096);
    const email = emailAddress(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password || Buffer.byteLength(password) > 256) throw new HttpError(401, 'Adresse e-mail ou mot de passe incorrect.');
    const principalKey = checkAttempts(req, 'login', email);

    const row = findUser.get(email);
    const candidate = await derivePassword(password, row?.password_salt ?? dummySalt);
    const matches = timingSafeEqual(candidate, row?.password_hash ?? dummyPassword);
    if (!row || !matches) throw new HttpError(401, 'Adresse e-mail ou mot de passe incorrect.');

    limits.delete(principalKey);
    const token = writeTransaction(db, () => saveSession(req, row.id, Date.now()));
    sendSession(req, res, 200, publicUser(row), token);
  }

  async function handle(req, res, url) {
    const route = `${req.method} ${url.pathname}`;
    switch (route) {
      case 'GET /api/session':
        sendJson(res, 200, { user: getUser(req), setupAvailable: setupAvailable() });
        return true;
      case 'POST /api/setup':
        await createAccount(req, res, true);
        return true;
      case 'POST /api/register':
        await createAccount(req, res, false);
        return true;
      case 'POST /api/login':
        await login(req, res);
        return true;
      case 'POST /api/logout': {
        const token = sessionToken(req);
        if (token) removeSession.run(digest(token));
        sendJson(res, 200, { user: null }, { 'Set-Cookie': cookie(req, '', 0) });
        return true;
      }
      case 'GET /api/invites':
        requireAdmin(req);
        sendJson(res, 200, { invites: allInvites.all().map(publicInvite) });
        return true;
      case 'POST /api/invites': {
        const admin = requireAdmin(req);
        checkAttempts(req, 'invite', admin.id);
        const id = randomUUID();
        const token = randomBytes(32).toString('base64url');
        const now = Date.now();
        insertInvite.run(id, digest(token), admin.id, now, now + inviteLifetime);
        const invite = publicInvite({ id, created_at: now, expires_at: now + inviteLifetime, revoked_at: null, use_count: 0 });
        sendJson(res, 201, { invite, token });
        return true;
      }
      case 'GET /api/users':
        requireAdmin(req);
        sendJson(res, 200, { users: allUsers.all().map(publicUser) });
        return true;
      default: {
        const match = req.method === 'DELETE' && /^\/api\/invites\/([0-9a-f-]{36})$/.exec(url.pathname);
        if (!match) return false;
        requireAdmin(req);
        if (!revokeInvite.run(Date.now(), match[1]).changes) throw new HttpError(404, 'Invitation introuvable.');
        sendJson(res, 200, { revoked: true });
        return true;
      }
    }
  }

  return { handle, getUser };
}
