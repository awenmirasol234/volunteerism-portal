import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { openDatabase } from '../backend/db/connection.js';
import { applyMigrations, migrationState } from '../backend/migrate.js';
import { hashPassword, verifyPassword } from '../backend/auth.js';
import { processPhotoJob, startPhotoWorker } from '../backend/photo-worker.js';
import { createActivitiesRouter } from '../backend/routes/activities.js';
import { removeFile, TEMP_DIRECTORY } from '../backend/uploads.js';
import { cleanActivityFields } from '../backend/validation.js';

test('migrations apply once and report current state', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'volunteerism-'));
  const store = openDatabase(path.join(directory, 'test.sqlite'));
  try {
    assert.equal(migrationState(store)[0].applied, false);
    applyMigrations(store);
    const state = migrationState(store);
    assert.equal(state.length, 3);
    assert.equal(state[0].applied, true);
    assert.equal(state[0].modified, false);
    assert.equal(state[1].applied, true);
    assert.equal(state[1].modified, false);
    assert.equal(state[2].applied, true);
    assert.equal(state[2].modified, false);
    applyMigrations(store);
    assert.equal(store.appliedMigrations().length, 3);
  } finally {
    store.db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('password hashes verify without storing the plaintext', () => {
  const password = 'Student123!';
  const hash = hashPassword(password);
  assert.notEqual(hash, password);
  assert.equal(verifyPassword(password, hash), true);
  assert.equal(verifyPassword('wrong-password', hash), false);
});

test('activity validation rejects invalid hours and dates', () => {
  assert.throws(
    () => cleanActivityFields({
      activityDate: '2026-02-31',
      eventName: 'Cleanup',
      volunteerHours: '0',
    }),
    /invalid|positive/i,
  );
});

test('bulk activity deletion validates every selected record before deleting', async () => {
  const records = new Map([
    [1, { id: 1, student_id: 7, status: 'PENDING' }],
    [2, { id: 2, student_id: 7, status: 'REVISION_REQUESTED' }],
    [3, { id: 3, student_id: 7, status: 'APPROVED' }],
  ]);
  const deleted = [];
  const store = {
    sessions: {
      byToken: () => ({ session_id: 1, id: 7, role: 'STUDENT', is_active: 1 }),
      touch() {},
    },
    activities: {
      byId: (id) => records.get(id),
      remove: (id) => {
        if (!records.has(id)) return { changes: 0 };
        records.delete(id);
        deleted.push(id);
        return { changes: 1 };
      },
    },
    photos: { byActivity: () => [] },
    photoJobs: { byActivity: () => [] },
    audit: { create() {} },
    transaction: (callback) => callback(),
  };
  const app = express();
  app.use(express.json());
  app.use('/api', createActivitiesRouter(store));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/activities`;
  const options = {
    method: 'DELETE',
    headers: { cookie: 'session=test', 'content-type': 'application/json' },
  };
  try {
    const rejected = await fetch(url, { ...options, body: JSON.stringify({ ids: [1, 3] }) });
    assert.equal(rejected.status, 404);
    assert.deepEqual(deleted, []);

    const response = await fetch(url, { ...options, body: JSON.stringify({ ids: [1, 2] }) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, count: 2 });
    assert.deepEqual(deleted, [1, 2]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('background photo jobs attach photos and mark activities ready', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'volunteerism-photo-'));
  const filePath = path.join(directory, 'photo.png');
  const photoPath = [];
  await writeFile(
    filePath,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  let job = {
    id: 1,
    activity_id: 4,
    files_json: JSON.stringify([{ path: filePath, originalname: 'photo.png', mimetype: 'image/png' }]),
    replace_existing: 0,
  };
  let photoStatus = '';
  const store = {
    activities: {
      byId: () => ({ id: 4, student_id: 7 }),
      setPhotoStatus: (_id, status) => { photoStatus = status; },
    },
    photoJobs: {
      byId: () => job,
      remove: () => { job = null; },
    },
    photos: {
      create: (_activityId, photo) => photoPath.push(photo.path),
    },
    audit: { create() {} },
    transaction: (callback) => callback(),
  };
  try {
    await processPhotoJob(store, 1);
    assert.equal(photoStatus, 'READY');
    assert.equal(photoPath.length, 1);
    assert.equal(job, null);
  } finally {
    await Promise.all(photoPath.map(removeFile));
    await rm(directory, { recursive: true, force: true });
  }
});

test('startPhotoWorker cleans up orphaned temp files while keeping pending job files', async () => {
  const orphanPath = path.join(TEMP_DIRECTORY, `test-orphan-${Date.now()}.jpg`);
  const keptPath = path.join(TEMP_DIRECTORY, `test-kept-${Date.now()}.jpg`);
  await writeFile(orphanPath, 'orphan');
  await writeFile(keptPath, 'kept');
  const store = {
    photoJobs: {
      pending: () => [{ id: 999, files_json: JSON.stringify([{ path: keptPath }]) }],
      byId: () => null,
    },
  };
  try {
    await startPhotoWorker(store);
    await assert.rejects(() => access(orphanPath), { code: 'ENOENT' });
    await access(keptPath);
  } finally {
    await removeFile(orphanPath);
    await removeFile(keptPath);
  }
});
