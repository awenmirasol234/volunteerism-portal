import {
  createHash,
  randomBytes,
  randomInt,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

const SESSION_DAYS = 7;
const RECOVERY_HOURS = 24;

export function now() {
  return new Date().toISOString();
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, stored) {
  const [, salt, expected] = String(stored).split('$');
  if (!salt || !expected) return false;
  const actual = scryptSync(password, salt, 64).toString('hex');
  const expectedBuffer = Buffer.from(expected, 'hex');
  const actualBuffer = Buffer.from(actual, 'hex');
  return expectedBuffer.length === actualBuffer.length
    && timingSafeEqual(expectedBuffer, actualBuffer);
}

export function hashToken(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function generateRecoveryCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function createSession(store, userId) {
  const token = randomBytes(32).toString('hex');
  const created = new Date();
  const expires = new Date(created.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  store.sessions.create(userId, hashToken(token), expires.toISOString(), created.toISOString());
  return { token, expiresAt: expires.toISOString() };
}

export function createRecoveryCode(store, userId) {
  const code = generateRecoveryCode();
  const created = new Date();
  const expires = new Date(created.getTime() + RECOVERY_HOURS * 60 * 60 * 1000);
  store.transaction(() => {
    store.recovery.invalidate(userId, created.toISOString());
    store.recovery.create(userId, hashToken(code), expires.toISOString(), created.toISOString());
  });
  return { code, expiresAt: expires.toISOString() };
}

export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    studentId: user.student_id,
    fullName: user.full_name,
    loginName: user.login_name,
    role: user.role,
    isActive: Boolean(user.is_active),
    mustChangePassword: Boolean(user.must_change_password),
  };
}

function cookies(request) {
  return Object.fromEntries(
    (request.headers.cookie ?? '')
      .split(';')
      .map((part) => part.trim().split('='))
      .filter(([key, value]) => key && value)
      .map(([key, ...value]) => [key, decodeURIComponent(value.join('='))]),
  );
}

export function sessionToken(request) {
  return cookies(request).session;
}

export function setSessionCookie(response, token, request = null, maxAge = SESSION_DAYS * 86400) {
  let secure = '';
  const proto = String(request?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim();
  if (request?.secure || proto === 'https') secure = '; Secure';
  response.setHeader(
    'Set-Cookie',
    `session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`,
  );
}

export function clearSessionCookie(response) {
  response.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
}

export function authenticate(store, request, response) {
  const token = sessionToken(request);
  if (!token) return null;
  const session = store.sessions.byToken(hashToken(token), now());
  if (!session || !session.is_active) {
    clearSessionCookie(response);
    return null;
  }
  store.sessions.touch(session.session_id, now());
  return session;
}

export function requireAuth(store, request, response, next) {
  const user = authenticate(store, request, response);
  if (!user) {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }
  request.user = user;
  next();
}

export function requireRole(...roles) {
  return (request, response, next) => {
    if (!roles.includes(request.user?.role)) {
      response.status(403).json({ error: 'You do not have permission to do that' });
      return;
    }
    next();
  };
}
