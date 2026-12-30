import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import {
  hashPassword,
  now,
  publicUser,
  requireAuth,
  requireRole,
} from '../auth.js';
import { ROLES } from '../constants.js';
import { notifyPendingCount } from '../notifications.js';
import { removePhotoJobFiles } from '../photo-worker.js';
import {
  cleanLoginName,
  cleanPassword,
  cleanText,
} from '../validation.js';
import { asId, audit, handle, removeStoredPhoto } from './helpers.js';

export function createAdminRouter(store) {
  const router = Router();
  const adminOnly = [requireAuth.bind(null, store), requireRole(ROLES.ADMIN)];

  router.get('/admin/dashboard', ...adminOnly, handle(async (_request, response) => {
    response.json({ stats: store.activities.statsAll(), roleCounts: store.users.roleCounts() });
  }));

  router.get('/admin/users', ...adminOnly, handle(async (request, response) => {
    response.json({
      users: store.users.list({
        search: cleanText(request.query.search, 'Search', { max: 120 }),
        role: cleanText(request.query.role, 'Role', { max: 30 }),
        active: cleanText(request.query.active, 'Active filter', { max: 20 }),
      }),
    });
  }));

  router.post('/admin/users', ...adminOnly, handle(async (request, response) => {
    const fullName = cleanText(request.body.fullName, 'Full name', { required: true, max: 160 });
    const loginName = cleanLoginName(request.body.loginName);
    const role = cleanText(request.body.role, 'Role', { required: true, max: 20 });
    if (![ROLES.ADMIN, ROLES.EVALUATOR].includes(role)) throw new Error('Only staff accounts can be created here');
    if (store.users.byLogin(loginName)) {
      response.status(409).json({ error: 'That login name is already in use' });
      return;
    }
    let temporaryPassword = randomBytes(9).toString('base64url');
    if (request.body.password) temporaryPassword = cleanPassword(request.body.password);
    const created = store.users.createStaff(fullName, loginName, hashPassword(temporaryPassword), role, now());
    const id = Number(created.lastInsertRowid);
    store.users.setPassword(hashPassword(temporaryPassword), true, id, now());
    audit(store, request.user.id, 'USER_CREATED', 'USER', id);
    response.status(201).json({
      user: publicUser(store.users.byId(id)),
      temporaryPassword,
    });
  }));

  router.patch('/admin/users/:id', ...adminOnly, handle(async (request, response) => {
    const id = asId(request.params.id);
    const user = store.users.byId(id);
    if (!user) {
      response.status(404).json({ error: 'User not found' });
      return;
    }
    if (request.body.fullName !== undefined) {
      store.users.updateProfile(cleanText(request.body.fullName, 'Full name', {
        required: true,
        max: 160,
      }), id, now());
    }
    if (request.body.isActive !== undefined) {
      store.users.setActive(Boolean(request.body.isActive), id, now());
      if (!request.body.isActive) store.sessions.removeForUser(id);
    }
    audit(store, request.user.id, 'USER_UPDATED', 'USER', id);
    response.json({ user: publicUser(store.users.byId(id)) });
  }));

  router.post('/admin/users/:id/reset-password', ...adminOnly,
    handle(async (request, response) => {
      const id = asId(request.params.id);
      const user = store.users.byId(id);
      if (!user) {
        response.status(404).json({ error: 'User not found' });
        return;
      }
      let temporaryPassword = randomBytes(9).toString('base64url');
      if (user.role === ROLES.STUDENT) temporaryPassword = user.student_id;
      store.transaction(() => {
        store.users.setPassword(hashPassword(temporaryPassword), true, id, now());
        store.sessions.removeForUser(id);
        audit(store, request.user.id, 'PASSWORD_RESET', 'USER', id);
      });
      response.json({ temporaryPassword });
    }));

  router.delete('/admin/users/:id', ...adminOnly, handle(async (request, response) => {
    const id = asId(request.params.id);
    if (id === request.user.id) {
      response.status(400).json({ error: 'You cannot delete your own account' });
      return;
    }
    const user = store.users.byId(id);
    if (!user) {
      response.status(404).json({ error: 'User not found' });
      return;
    }
    const photos = store.photos.byUser(id);
    const jobs = store.photoJobs.byUser(id);
    store.transaction(() => {
      store.evaluations.removeByEvaluator(id);
      const result = store.users.remove(id);
      if (!result.changes) throw new Error('User not found');
      audit(store, request.user.id, 'USER_DELETED', 'USER', id, user.student_id || user.login_name || '');
    });
    await Promise.all([
      ...photos.map(removeStoredPhoto),
      ...jobs.map(removePhotoJobFiles),
    ]);
    notifyPendingCount(store);
    response.json({ ok: true });
  }));

  router.get('/admin/activities', ...adminOnly, handle(async (request, response) => {
    response.json({
      activities: store.activities.allForAdmin({
        search: cleanText(request.query.search, 'Search', { max: 120 }),
        status: cleanText(request.query.status, 'Status', { max: 30 }),
      }),
    });
  }));

  router.get('/admin/evaluations', ...adminOnly, handle(async (_request, response) => {
    response.json({ evaluations: store.evaluations.recent() });
  }));

  router.get('/admin/audit-logs', ...adminOnly, handle(async (_request, response) => {
    response.json({ logs: store.audit.list() });
  }));

  return router;
}
