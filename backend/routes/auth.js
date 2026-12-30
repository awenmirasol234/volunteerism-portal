import { Router } from 'express';
import {
  clearSessionCookie,
  createRecoveryCode,
  createSession,
  hashPassword,
  hashToken,
  publicUser,
  requireAuth,
  sessionToken,
  setSessionCookie,
  verifyPassword,
  now,
} from '../auth.js';
import {
  cleanLoginName,
  cleanPassword,
  cleanStudentId,
  cleanText,
} from '../validation.js';
import { audit, handle } from './helpers.js';

export function createAuthRouter(store) {
  const router = Router();

  router.post('/auth/register', handle(async (request, response) => {
    const studentId = cleanStudentId(request.body.studentId);
    const fullName = cleanText(request.body.fullName, 'Full name', { required: true, max: 160 });
    const password = cleanPassword(request.body.password);
    if (store.users.byLogin(studentId)) {
      response.status(409).json({ error: 'That Student ID is already registered' });
      return;
    }
    const created = store.users.createStudent(studentId, fullName, hashPassword(password), now());
    const user = store.users.byId(Number(created.lastInsertRowid));
    const recovery = createRecoveryCode(store, user.id);
    audit(store, user.id, 'REGISTERED', 'USER', user.id);
    response.status(201).json({
      user: publicUser(user),
      recoveryCode: recovery.code,
      recoveryExpiresAt: recovery.expiresAt,
    });
  }));

  router.post('/auth/login', handle(async (request, response) => {
    const identifier = cleanText(request.body.identifier, 'Student ID or login name', {
      required: true,
      max: 80,
    });
    const password = String(request.body.password ?? '');
    const user = store.users.byLogin(identifier);
    if (!user || !user.is_active || !verifyPassword(password, user.password_hash)) {
      response.status(401).json({ error: 'Invalid credentials' });
      return;
    }
    const session = createSession(store, user.id);
    setSessionCookie(response, session.token, request);
    response.json({ user: publicUser(user) });
  }));

  router.post('/auth/logout', handle(async (request, response) => {
    const token = sessionToken(request);
    if (token) store.sessions.remove(hashToken(token));
    clearSessionCookie(response);
    response.json({ ok: true });
  }));

  router.post('/auth/recover', handle(async (request, response) => {
    const identifier = cleanText(request.body.identifier, 'Student ID or login name', {
      required: true,
      max: 80,
    });
    const code = cleanText(request.body.recoveryCode, 'Recovery code', { required: true, max: 100 });
    const password = cleanPassword(request.body.password);
    const user = store.users.byLogin(identifier);
    const recovery = user && store.recovery.active(user.id, now());
    if (!/^\d{6}$/.test(code) || !user || !recovery || hashToken(code) !== recovery.code_hash) {
      response.status(400).json({ error: 'The recovery details are invalid or expired' });
      return;
    }
    store.transaction(() => {
      store.recovery.use(recovery.id, now());
      store.users.setPassword(hashPassword(password), false, user.id, now());
      store.sessions.removeForUser(user.id);
    });
    audit(store, user.id, 'PASSWORD_RECOVERED', 'USER', user.id);
    response.json({ ok: true });
  }));

  router.post('/auth/change-password', requireAuth.bind(null, store), handle(async (request, response) => {
    const user = store.users.byId(request.user.id);
    if (!user.must_change_password) {
      const currentPassword = String(request.body.currentPassword ?? '');
      if (!verifyPassword(currentPassword, user.password_hash)) {
        response.status(400).json({ error: 'Current password is incorrect' });
        return;
      }
    }
    const password = cleanPassword(request.body.password);
    store.transaction(() => {
      store.users.setPassword(hashPassword(password), false, request.user.id, now());
      store.sessions.removeForUser(request.user.id);
    });
    const session = createSession(store, request.user.id);
    setSessionCookie(response, session.token, request);
    audit(store, request.user.id, 'PASSWORD_CHANGED', 'USER', request.user.id);
    response.json({ user: publicUser(store.users.byId(request.user.id)) });
  }));

  router.get('/me', requireAuth.bind(null, store), (request, response) => {
    response.json({ user: publicUser(store.users.byId(request.user.id)) });
  });

  router.patch('/me', requireAuth.bind(null, store), handle(async (request, response) => {
    const fullName = cleanText(request.body.fullName, 'Full name', { required: true, max: 160 });
    store.users.updateProfile(fullName, request.user.id, now());
    response.json({ user: publicUser(store.users.byId(request.user.id)) });
  }));

  return router;
}
