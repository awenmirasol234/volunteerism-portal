import path from 'node:path';
import { Router } from 'express';
import { now, publicUser, requireAuth } from '../auth.js';
import { PHOTO_LIMITS } from '../constants.js';
import { notifyPendingCount } from '../notifications.js';
import { queuePhotoJob, removePhotoJobFiles } from '../photo-worker.js';
import { canDeleteActivity, canEditActivity } from '../permissions.js';
import {
  cleanActivityFields,
} from '../validation.js';
import {
  PHOTO_DIRECTORY,
  removeFile,
  uploadPhotos,
} from '../uploads.js';
import {
  asId,
  audit,
  bundle,
  canReadActivity,
  handle,
  removeStoredPhoto,
  studentOnly,
  uploadErrorHandler,
} from './helpers.js';

export function createActivitiesRouter(store) {
  const router = Router();
  const students = studentOnly(store);

  router.get('/student/dashboard', ...students, handle(async (request, response) => {
    response.json({
      user: publicUser(request.user),
      stats: store.activities.statsForStudent(request.user.id),
      activities: store.activities.listByStudent(request.user.id),
    });
  }));

  router.get('/activities', ...students, handle(async (request, response) => {
    response.json({ activities: store.activities.listByStudent(request.user.id) });
  }));

  router.post('/activities', ...students, uploadPhotos.array('photos', PHOTO_LIMITS.maxFiles), uploadErrorHandler,
    handle(async (request, response) => {
      const files = request.files ?? [];
      let jobId;
      let persisted = false;
      try {
        const fields = cleanActivityFields(request.body);
        if (!files.length) throw new Error('At least one supporting photo is required');
        const jobFiles = files.map(({ path: filePath, originalname, mimetype }) => ({
          path: filePath,
          originalname,
          mimetype,
        }));
        const activityId = store.transaction(() => {
          const createdAt = now();
          const result = store.activities.create(request.user.id, fields, createdAt);
          const id = Number(result.lastInsertRowid);
          const job = store.photoJobs.create(id, jobFiles, false, createdAt);
          jobId = Number(job.lastInsertRowid);
          audit(store, request.user.id, 'ACTIVITY_SUBMITTED', 'ACTIVITY', id);
          return id;
        });
        persisted = true;
        queuePhotoJob(store, jobId);
        response.status(202).json({ activity: bundle(store, activityId) });
      } catch (error) {
        if (!persisted) await Promise.all(files.map((file) => removeFile(file.path)));
        throw error;
      }
    }));

  router.delete('/activities', ...students, handle(async (request, response) => {
    if (!Array.isArray(request.body?.ids) || !request.body.ids.length) {
      response.status(400).json({ error: 'At least one activity is required' });
      return;
    }
    const ids = [...new Set(request.body.ids.map(asId))];
    const activities = ids.map((id) => store.activities.byId(id));
    if (activities.some((activity) => !activity || !canDeleteActivity(activity, request.user))) {
      response.status(404).json({ error: 'One or more activities cannot be deleted' });
      return;
    }
    const photos = activities.flatMap((activity) => store.photos.byActivity(activity.id));
    const jobs = activities.flatMap((activity) => store.photoJobs.byActivity(activity.id));
    store.transaction(() => {
      for (const id of ids) {
        const result = store.activities.remove(id);
        if (!result.changes) throw new Error('One or more activities cannot be deleted');
        audit(store, request.user.id, 'ACTIVITY_DELETED', 'ACTIVITY', id);
      }
    });
    await Promise.all([
      ...photos.map(removeStoredPhoto),
      ...jobs.map(removePhotoJobFiles),
    ]);
    notifyPendingCount(store);
    response.json({ ok: true, count: ids.length });
  }));

  router.get('/activities/:id', requireAuth.bind(null, store), handle(async (request, response) => {
    const activity = store.activities.byId(asId(request.params.id));
    if (!activity || !canReadActivity(activity, request.user)) {
      response.status(404).json({ error: 'Activity not found' });
      return;
    }
    response.json({ activity: bundle(store, activity.id) });
  }));

  router.patch('/activities/:id', ...students, uploadPhotos.array('photos', PHOTO_LIMITS.maxFiles), uploadErrorHandler,
    handle(async (request, response) => {
      const id = asId(request.params.id);
      const activity = store.activities.byId(id);
      if (!activity || !canEditActivity(activity, request.user)) {
        response.status(404).json({ error: 'Activity cannot be edited' });
        return;
      }
      const files = request.files ?? [];
      if (activity.photo_status === 'PROCESSING' && files.length) {
        await Promise.all(files.map((file) => removeFile(file.path)));
        response.status(409).json({ error: 'Photo processing is already in progress' });
        return;
      }
      let jobId;
      let persisted = false;
      try {
        const fields = cleanActivityFields(request.body);
        const jobFiles = files.map(({ path: filePath, originalname, mimetype }) => ({
          path: filePath,
          originalname,
          mimetype,
        }));
        store.transaction(() => {
          const updatedAt = now();
          const result = store.activities.update(id, fields, updatedAt);
          if (!result.changes) throw new Error('Activity cannot be edited');
          if (files.length) {
            store.activities.setPhotoStatus(id, 'PROCESSING', '', updatedAt);
            const job = store.photoJobs.create(id, jobFiles, true, updatedAt);
            jobId = Number(job.lastInsertRowid);
          }
          audit(store, request.user.id, 'ACTIVITY_UPDATED', 'ACTIVITY', id);
        });
        persisted = true;
        if (jobId) queuePhotoJob(store, jobId);
        response.status(jobId ? 202 : 200).json({ activity: bundle(store, id) });
      } catch (error) {
        if (!persisted) await Promise.all(files.map((file) => removeFile(file.path)));
        throw error;
      }
    }));

  router.delete('/activities/:id', ...students, handle(async (request, response) => {
    const id = asId(request.params.id);
    const activity = store.activities.byId(id);
    if (!activity || !canDeleteActivity(activity, request.user)) {
      response.status(404).json({ error: 'Activity cannot be deleted' });
      return;
    }
    const photos = store.photos.byActivity(id);
    const jobs = store.photoJobs.byActivity(id);
    store.transaction(() => {
      const result = store.activities.remove(id);
      if (!result.changes) throw new Error('Activity cannot be deleted');
      audit(store, request.user.id, 'ACTIVITY_DELETED', 'ACTIVITY', id);
    });
    await Promise.all([
      ...photos.map(removeStoredPhoto),
      ...jobs.map(removePhotoJobFiles),
    ]);
    notifyPendingCount(store);
    response.json({ ok: true });
  }));

  router.get('/activities/:activityId/photos/:photoId', requireAuth.bind(null, store),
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

  return router;
}
