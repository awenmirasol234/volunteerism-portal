import path from 'node:path';
import { Router } from 'express';
import { now, publicUser, requireAuth } from '../auth.js';
import { canEditActivity } from '../permissions.js';
import {
  cleanActivityFields,
} from '../validation.js';
import {
  PHOTO_DIRECTORY,
  uploadPhotos,
} from '../uploads.js';
import {
  asId,
  audit,
  bundle,
  canReadActivity,
  compressFiles,
  handle,
  removeCompressed,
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

  router.post('/activities', ...students, uploadPhotos.array('photos', 10), uploadErrorHandler,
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

  router.delete('/activities', ...students, handle(async (request, response) => {
    if (!Array.isArray(request.body?.ids) || !request.body.ids.length) {
      response.status(400).json({ error: 'At least one activity is required' });
      return;
    }
    const ids = [...new Set(request.body.ids.map(asId))];
    const activities = ids.map((id) => store.activities.byId(id));
    if (activities.some((activity) => !activity || !canEditActivity(activity, request.user))) {
      response.status(404).json({ error: 'One or more activities cannot be deleted' });
      return;
    }
    const photos = activities.flatMap((activity) => store.photos.byActivity(activity.id));
    store.transaction(() => {
      for (const id of ids) {
        const result = store.activities.remove(id);
        if (!result.changes) throw new Error('One or more activities cannot be deleted');
        audit(store, request.user.id, 'ACTIVITY_DELETED', 'ACTIVITY', id);
      }
    });
    await Promise.all(photos.map(removeStoredPhoto));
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

  router.patch('/activities/:id', ...students, uploadPhotos.array('photos', 10), uploadErrorHandler,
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
        await Promise.all(oldPhotos.map(removeStoredPhoto));
        response.json({ activity: bundle(store, id) });
      } catch (error) {
        await removeCompressed(compressed);
        throw error;
      }
    }));

  router.delete('/activities/:id', ...students, handle(async (request, response) => {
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
    await Promise.all(photos.map(removeStoredPhoto));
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
