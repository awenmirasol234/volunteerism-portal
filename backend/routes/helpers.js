import path from 'node:path';
import { canReviewActivity, ownsActivity } from '../permissions.js';
import { compressPhoto, PHOTO_DIRECTORY, removeFile } from '../uploads.js';
import { now, requireAuth, requireRole } from '../auth.js';
import { PHOTO_LIMITS, ROLES } from '../constants.js';

export function asId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new Error('Invalid identifier');
  return id;
}

function publicPhoto(photo) {
  return {
    id: photo.id,
    originalName: photo.original_name,
    mimeType: photo.mime_type,
    fileSize: photo.file_size,
    url: `/api/activities/${photo.activity_id}/photos/${photo.id}`,
  };
}

export function bundle(store, id) {
  const activity = store.activities.byId(id);
  if (!activity) return null;
  return {
    ...activity,
    photos: store.photos.byActivity(id).map(publicPhoto),
    evaluations: store.evaluations.history(id),
  };
}

export function canReadActivity(activity, user) {
  return ownsActivity(activity, user)
    || (activity?.photo_status === 'READY' && canReviewActivity(activity, user));
}

export async function compressFiles(files = []) {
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

export async function removeCompressed(photos) {
  await Promise.all((photos ?? []).map((photo) => removeFile(photo.path)));
}

export function removeStoredPhoto(photo) {
  return removeFile(path.join(PHOTO_DIRECTORY, photo.storage_name));
}

export function audit(store, userId, action, entityType, entityId, details = '') {
  store.audit.create(userId, action, entityType, entityId, details, now());
}

export function handle(handler) {
  return async (request, response, next) => {
    try {
      await handler(request, response, next);
    } catch (error) {
      next(error);
    }
  };
}

export function uploadErrorHandler(error, _request, response, next) {
  if (!error) return next();
  if (error.name === 'MulterError') {
    const detail = error.code === 'LIMIT_UNEXPECTED_FILE' || error.code === 'LIMIT_FILE_COUNT'
      ? `You can upload at most ${PHOTO_LIMITS.maxFiles} photos per activity`
      : `Photo upload failed: ${error.message}`;
    response.status(400).json({ error: detail });
    return;
  }
  next(error);
}

export function studentOnly(store) {
  return [requireAuth.bind(null, store), requireRole(ROLES.STUDENT)];
}

export function reviewerOnly(store) {
  return [requireAuth.bind(null, store), requireRole(ROLES.EVALUATOR, ROLES.ADMIN)];
}
