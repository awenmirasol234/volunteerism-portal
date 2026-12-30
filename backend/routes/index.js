import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { ROLES } from '../../shared/constants.js';
import {
  authenticate,
  clearSessionCookie,
  createRecoveryCode,
  createSession,
  hashPassword,
  hashToken,
  publicUser,
  requireAuth,
  requireRole,
  sessionToken,
  setSessionCookie,
  verifyPassword,
  now,
} from '../auth.js';
import { canEditActivity, canReviewActivity, ownsActivity } from '../permissions.js';
import {
  cleanActivityFields,
  cleanEvaluation,
  cleanLoginName,
  cleanPassword,
  cleanStudentId,
  cleanText,
} from '../validation.js';
import {
  compressPhoto,
  PHOTO_DIRECTORY,
  removeFile,
  uploadPhotos,
} from '../uploads.js';

const asId = (value) => {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new Error('Invalid identifier');
  return id;
};

const publicPhoto = (photo) => ({
  id: photo.id,
  originalName: photo.original_name,
  mimeType: photo.mime_type,
  fileSize: photo.file_size,
  url: `/api/activities/${photo.activity_id}/photos/${photo.id}`,
});

function bundle(store, id) {
  const activity = store.activities.byId(id);
  if (!activity) return null;
  return {
    ...activity,
    photos: store.photos.byActivity(id).map(publicPhoto),
    evaluations: store.evaluations.history(id),
  };
}

function canReadActivity(activity, user) {
  return ownsActivity(activity, user)
    || canReviewActivity(activity, user);
}

async function compressFiles(files = []) {
  const compressed = [];
  try {
    for (const file of files) compressed.push(await compressPhoto(file));
    return compressed;
  } catch (error) {
    await Promise.all(compressed.map((photo) => removeFile(photo.path)));
    throw error;
  } finally {
    await Promise.all(files.map((file) => removeFile(file.path)));
  }
}

async function removeCompressed(photos) {
  await Promise.all((photos ?? []).map((photo) => removeFile(photo.path)));
}

function audit(store, userId, action, entityType, entityId, details = '') {
  store.audit.create(userId, action, entityType, entityId, details, now());
}

function sendError(response, error) {
  const status = /required|invalid|must be|only|too long|positive|not found|already exists|locked|permission/i.test(error.message)
    ? 400
    : 500;
  response.status(status).json({ error: error.message || 'Request failed' });
}

function handle(handler) {
  return async (request, response, next) => {
    try {
      await handler(request, response, next);
    } catch (error) {
      next(error);
    }
  };
}

function uploadErrorHandler(error, _request, response, next) {
  if (!error) return next();
  if (error.name === 'MulterError') {
    response.status(400).json({ error: `Photo upload failed: ${error.message}` });
    return;
  }
  next(error);
}

export function registerRoutes(app, store) {
  app.get('/api/health', (_request, response) => response.json({ ok: true }));

  app.post('/api/auth/register', handle(async (request, response) => {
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

  app.post('/api/auth/login', handle(async (request, response) => {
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
    setSessionCookie(response, session.token);
    response.json({ user: publicUser(user) });
  }));

  app.post('/api/auth/logout', handle(async (request, response) => {
    const token = sessionToken(request);
    if (token) store.sessions.remove(hashToken(token));
    clearSessionCookie(response);
    response.json({ ok: true });
  }));

  app.post('/api/auth/recover', handle(async (request, response) => {
    const identifier = cleanText(request.body.identifier, 'Student ID or login name', {
      required: true,
      max: 80,
    });
    const code = cleanText(request.body.recoveryCode, 'Recovery code', { required: true, max: 100 });
    const password = cleanPassword(request.body.password);
    const user = store.users.byLogin(identifier);
    const recovery = user && store.recovery.active(user.id, now());
    if (!user || !recovery || hashToken(code.toUpperCase()) !== recovery.code_hash) {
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

  app.post('/api/auth/change-password', requireAuth.bind(null, store), handle(async (request, response) => {
    const password = cleanPassword(request.body.password);
    store.transaction(() => {
      store.users.setPassword(hashPassword(password), false, request.user.id, now());
      store.sessions.removeForUser(request.user.id);
    });
    const session = createSession(store, request.user.id);
    setSessionCookie(response, session.token);
    audit(store, request.user.id, 'PASSWORD_CHANGED', 'USER', request.user.id);
    response.json({ user: publicUser(store.users.byId(request.user.id)) });
  }));

  app.get('/api/me', requireAuth.bind(null, store), (request, response) => {
    response.json({ user: publicUser(store.users.byId(request.user.id)) });
  });

  app.patch('/api/me', requireAuth.bind(null, store), handle(async (request, response) => {
    const fullName = cleanText(request.body.fullName, 'Full name', { required: true, max: 160 });
    store.users.updateProfile(fullName, request.user.id, now());
    response.json({ user: publicUser(store.users.byId(request.user.id)) });
  }));

  const studentOnly = [requireAuth.bind(null, store), requireRole(ROLES.STUDENT)];
  const reviewer = [requireAuth.bind(null, store), requireRole(ROLES.EVALUATOR, ROLES.ADMIN)];

  app.get('/api/student/dashboard', ...studentOnly, handle(async (request, response) => {
    response.json({
      user: publicUser(store.users.byId(request.user.id)),
      stats: store.activities.statsForStudent(request.user.id),
      activities: store.activities.listByStudent(request.user.id),
    });
  }));

  app.get('/api/activities', ...studentOnly, handle(async (request, response) => {
    response.json({ activities: store.activities.listByStudent(request.user.id) });
  }));

  app.post('/api/activities', ...studentOnly, uploadPhotos.array('photos', 10), uploadErrorHandler,
    handle(async (request, response) => {
      const fields = cleanActivityFields(request.body);
      if (!request.files?.length) throw new Error('At least one supporting photo is required');
      const compressed = await compressFiles(request.files);
      try {
        const activityId = store.transaction(() => {
          const result = store.activities.create(request.user.id, fields, now());
          const id = Number(result.lastInsertRowid);
          for (const photo of compressed) store.photos.create(id, photo, now());
          audit(store, request.user.id, 'ACTIVITY_SUBMITTED', 'ACTIVITY', id);
          return id;
        });
        response.status(201).json({ activity: bundle(store, activityId) });
      } catch (error) {
        await removeCompressed(compressed);
        throw error;
      }
    }));

  app.get('/api/activities/:id', requireAuth.bind(null, store), handle(async (request, response) => {
    const activity = store.activities.byId(asId(request.params.id));
    if (!activity || !canReadActivity(activity, request.user)) {
      response.status(404).json({ error: 'Activity not found' });
      return;
    }
    response.json({ activity: bundle(store, activity.id) });
  }));

  app.patch('/api/activities/:id', ...studentOnly, uploadPhotos.array('photos', 10), uploadErrorHandler,
    handle(async (request, response) => {
      const id = asId(request.params.id);
      const activity = store.activities.byId(id);
      if (!activity || !canEditActivity(activity, request.user)) {
        response.status(404).json({ error: 'Activity cannot be edited' });
        return;
      }
      const fields = cleanActivityFields(request.body);
      const compressed = await compressFiles(request.files ?? []);
      let oldPhotos = [];
      if (compressed.length) oldPhotos = store.photos.byActivity(id);
      try {
        store.transaction(() => {
          const result = store.activities.update(id, fields, now());
          if (!result.changes) throw new Error('Activity cannot be edited');
          if (compressed.length) {
            store.photos.removeForActivity(id);
            for (const photo of compressed) store.photos.create(id, photo, now());
          }
          audit(store, request.user.id, 'ACTIVITY_UPDATED', 'ACTIVITY', id);
        });
        await Promise.all(oldPhotos.map((photo) => removeFile(path.join(PHOTO_DIRECTORY, photo.storage_name))));
        response.json({ activity: bundle(store, id) });
      } catch (error) {
        await removeCompressed(compressed);
        throw error;
      }
    }));

  app.delete('/api/activities/:id', ...studentOnly, handle(async (request, response) => {
    const id = asId(request.params.id);
    const activity = store.activities.byId(id);
    if (!activity || !canEditActivity(activity, request.user)) {
      response.status(404).json({ error: 'Activity cannot be deleted' });
      return;
    }
    const photos = store.photos.byActivity(id);
    store.transaction(() => {
      const result = store.activities.remove(id);
      if (!result.changes) throw new Error('Activity cannot be deleted');
      audit(store, request.user.id, 'ACTIVITY_DELETED', 'ACTIVITY', id);
    });
    await Promise.all(photos.map((photo) => removeFile(path.join(PHOTO_DIRECTORY, photo.storage_name))));
    response.json({ ok: true });
  }));

  app.get('/api/activities/:activityId/photos/:photoId', requireAuth.bind(null, store),
    handle(async (request, response) => {
      const activity = store.activities.byId(asId(request.params.activityId));
      const photo = store.photos.byId(asId(request.params.photoId));
      if (!activity || !photo || photo.activity_id !== activity.id || !canReadActivity(activity, request.user)) {
        response.status(404).end();
        return;
      }
      response.type(photo.mime_type);
      response.sendFile(path.join(PHOTO_DIRECTORY, photo.storage_name));
    }));

  app.get('/api/evaluator/dashboard', ...reviewer, handle(async (_request, response) => {
    response.json({ stats: store.activities.statsAll() });
  }));

  app.get('/api/evaluator/students', ...reviewer, handle(async (request, response) => {
    response.json({
      students: store.users.list({
        search: cleanText(request.query.search, 'Search', { max: 120 }),
        role: ROLES.STUDENT,
        active: 'active',
      }),
    });
  }));

  app.get('/api/evaluator/submissions', ...reviewer, handle(async (request, response) => {
    response.json({
      submissions: store.activities.forEvaluator({
        search: cleanText(request.query.search, 'Search', { max: 120 }),
        date: cleanText(request.query.date, 'Date', { max: 10 }),
        status: cleanText(request.query.status, 'Status', { max: 30 }),
      }),
    });
  }));

  app.get('/api/evaluator/submissions/:id', ...reviewer, handle(async (request, response) => {
    const activity = store.activities.byId(asId(request.params.id));
    if (!activity) {
      response.status(404).json({ error: 'Submission not found' });
      return;
    }
    response.json({ activity: bundle(store, activity.id) });
  }));

  app.post('/api/evaluator/submissions/:id/evaluations', ...reviewer,
    handle(async (request, response) => {
      const id = asId(request.params.id);
      const activity = store.activities.byId(id);
      if (!activity) {
        response.status(404).json({ error: 'Submission not found' });
        return;
      }
      if (!['PENDING', 'REVISION_REQUESTED'].includes(activity.status)) {
        throw new Error('This submission is locked after evaluation');
      }
      const evaluation = cleanEvaluation(request.body);
      store.transaction(() => {
        store.evaluations.create(id, request.user.id, evaluation.status, evaluation.remarks, now());
        store.evaluations.updateActivityStatus(id, evaluation.status, now());
        audit(store, request.user.id, 'ACTIVITY_EVALUATED', 'ACTIVITY', id, JSON.stringify(evaluation));
      });
      response.json({ activity: bundle(store, id) });
    }));

  app.get('/api/evaluator/evaluations', ...reviewer, handle(async (request, response) => {
    response.json({ evaluations: store.evaluations.recent() });
  }));

  app.get('/api/admin/dashboard', requireAuth.bind(null, store), requireRole(ROLES.ADMIN),
    handle(async (_request, response) => {
      response.json({ stats: store.activities.statsAll(), roleCounts: store.users.roleCounts() });
    }));

  app.get('/api/admin/users', requireAuth.bind(null, store), requireRole(ROLES.ADMIN),
    handle(async (request, response) => {
      response.json({
        users: store.users.list({
          search: cleanText(request.query.search, 'Search', { max: 120 }),
          role: cleanText(request.query.role, 'Role', { max: 30 }),
          active: cleanText(request.query.active, 'Active filter', { max: 20 }),
        }),
      });
    }));

  app.post('/api/admin/users', requireAuth.bind(null, store), requireRole(ROLES.ADMIN),
    handle(async (request, response) => {
      const fullName = cleanText(request.body.fullName, 'Full name', { required: true, max: 160 });
      const loginName = cleanLoginName(request.body.loginName);
      const role = cleanText(request.body.role, 'Role', { required: true, max: 20 });
      if (![ROLES.ADMIN, ROLES.EVALUATOR].includes(role)) throw new Error('Only staff accounts can be created here');
      if (store.users.byLogin(loginName)) {
        response.status(409).json({ error: 'That login name is already in use' });
        return;
      }
      const temporaryPassword = request.body.password
        ? cleanPassword(request.body.password)
        : randomBytes(9).toString('base64url');
      const created = store.users.createStaff(fullName, loginName, hashPassword(temporaryPassword), role, now());
      const id = Number(created.lastInsertRowid);
      store.users.setPassword(hashPassword(temporaryPassword), true, id, now());
      audit(store, request.user.id, 'USER_CREATED', 'USER', id);
      response.status(201).json({
        user: publicUser(store.users.byId(id)),
        temporaryPassword,
      });
    }));

  app.patch('/api/admin/users/:id', requireAuth.bind(null, store), requireRole(ROLES.ADMIN),
    handle(async (request, response) => {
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

  app.post('/api/admin/users/:id/reset-password', requireAuth.bind(null, store), requireRole(ROLES.ADMIN),
    handle(async (request, response) => {
      const id = asId(request.params.id);
      const user = store.users.byId(id);
      if (!user) {
        response.status(404).json({ error: 'User not found' });
        return;
      }
      const temporaryPassword = user.role === ROLES.STUDENT
        ? user.student_id
        : randomBytes(9).toString('base64url');
      store.transaction(() => {
        store.users.setPassword(hashPassword(temporaryPassword), true, id, now());
        store.sessions.removeForUser(id);
        audit(store, request.user.id, 'PASSWORD_RESET', 'USER', id);
      });
      response.json({ temporaryPassword });
    }));

  app.get('/api/admin/activities', requireAuth.bind(null, store), requireRole(ROLES.ADMIN),
    handle(async (request, response) => {
      response.json({
        activities: store.activities.allForAdmin({
          search: cleanText(request.query.search, 'Search', { max: 120 }),
          status: cleanText(request.query.status, 'Status', { max: 30 }),
        }),
      });
    }));

  app.get('/api/admin/evaluations', requireAuth.bind(null, store), requireRole(ROLES.ADMIN),
    handle(async (_request, response) => {
      response.json({ evaluations: store.evaluations.recent() });
    }));

  app.get('/api/admin/audit-logs', requireAuth.bind(null, store), requireRole(ROLES.ADMIN),
    handle(async (_request, response) => {
      response.json({ logs: store.audit.list() });
    }));
}
