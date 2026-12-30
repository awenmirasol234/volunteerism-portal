import { now } from './auth.js';
import { compressFiles, removeCompressed, audit } from './routes/helpers.js';
import { PHOTO_DIRECTORY, removeFile } from './uploads.js';

const queued = new Set();
const pending = [];
let running = false;

async function removeJobFiles(files) {
  await Promise.all(files.map((file) => removeFile(file.path)));
}

export async function removePhotoJobFiles(job) {
  try {
    await removeJobFiles(JSON.parse(job.files_json));
  } catch {
    // The worker will mark malformed jobs as failed when it runs.
  }
}

function runNext() {
  if (running || !pending.length) return;
  running = true;
  const { store, jobId } = pending.shift();
  processPhotoJob(store, jobId)
    .catch((error) => console.error(`Photo job ${jobId} failed: ${error.message}`))
    .finally(() => {
      queued.delete(jobId);
      running = false;
      runNext();
    });
}

export function queuePhotoJob(store, jobId) {
  if (queued.has(jobId)) return;
  queued.add(jobId);
  pending.push({ store, jobId });
  setImmediate(runNext);
}

export function startPhotoWorker(store) {
  for (const job of store.photoJobs.pending()) queuePhotoJob(store, job.id);
}

export async function processPhotoJob(store, jobId) {
  const job = store.photoJobs.byId(jobId);
  if (!job) return;

  let files = [];
  let compressed = [];
  try {
    files = JSON.parse(job.files_json);
    if (!Array.isArray(files)) throw new Error('Photo job files are invalid');
    if (!store.activities.byId(job.activity_id)) {
      await removeJobFiles(files);
      store.photoJobs.remove(jobId);
      return;
    }

    compressed = await compressFiles(files);
    let oldPhotos = [];
    const saved = store.transaction(() => {
      const activity = store.activities.byId(job.activity_id);
      if (!activity || !store.photoJobs.byId(jobId)) return false;
      if (job.replace_existing) {
        oldPhotos = store.photos.byActivity(job.activity_id);
        store.photos.removeForActivity(job.activity_id);
      }
      for (const photo of compressed) store.photos.create(job.activity_id, photo, now());
      store.activities.setPhotoStatus(job.activity_id, 'READY', '', now());
      store.photoJobs.remove(jobId);
      audit(store, activity.student_id, 'PHOTOS_READY', 'ACTIVITY', job.activity_id);
      return true;
    });
    if (!saved) {
      await removeCompressed(compressed);
      return;
    }
    await Promise.all(oldPhotos.map((photo) => removeFile(`${PHOTO_DIRECTORY}/${photo.storage_name}`)))
      .catch((error) => console.error(`Unable to remove replaced photos: ${error.message}`));
  } catch (error) {
    await removeCompressed(compressed);
    await removeJobFiles(files);
    try {
      const activity = store.activities.byId(job.activity_id);
      if (activity) {
        store.transaction(() => {
          store.activities.setPhotoStatus(
            job.activity_id,
            'FAILED',
            String(error.message || 'Photo processing failed').slice(0, 500),
            now(),
          );
          store.photoJobs.remove(jobId);
          audit(store, activity.student_id, 'PHOTOS_FAILED', 'ACTIVITY', job.activity_id, error.message);
        });
      } else {
        store.photoJobs.remove(jobId);
      }
    } catch (stateError) {
      console.error(`Unable to record photo job ${jobId} failure: ${stateError.message}`);
    }
  }
}
