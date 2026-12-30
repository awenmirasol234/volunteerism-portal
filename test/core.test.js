import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { openDatabase } from '../backend/db/connection.js';
import { applyMigrations, migrationState } from '../backend/migrate.js';
import { hashPassword, verifyPassword, setSessionCookie, generateRecoveryCode } from '../backend/auth.js';
import { addEvaluatorStream, notifyPendingCount } from '../backend/notifications.js';
import { processPhotoJob, startPhotoWorker } from '../backend/photo-worker.js';
import { createActivitiesRouter } from '../backend/routes/activities.js';
import { createAdminRouter } from '../backend/routes/admin.js';
import { createAuthRouter } from '../backend/routes/auth.js';
import { createEvaluatorRouter } from '../backend/routes/evaluator.js';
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

test('POST /api/activities rejects more than 10 photos with a clear error', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const store = {
    sessions: {
      byToken: () => ({ session_id: 1, id: 7, role: 'STUDENT', is_active: 1 }),
      touch() {},
    },
    activities: {},
    photoJobs: {},
    photos: {},
    evaluations: {},
    audit: { create() {} },
    transaction: (callback) => callback(),
  };
  const app = express();
  app.use('/api', createActivitiesRouter(store));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const form = new FormData();
  form.append('activityDate', '2026-12-30');
  form.append('eventName', 'Tree planting');
  form.append('volunteerHours', '4');
  for (let i = 0; i < 11; i += 1) {
    form.append('photos', new Blob([png], { type: 'image/png' }), `photo-${i}.png`);
  }
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/activities`, {
      method: 'POST',
      headers: { cookie: 'session=test' },
      body: form,
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: 'You can upload at most 10 photos per activity',
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('POST /api/auth/change-password verifies currentPassword when not forced', async () => {
  let passwordHash = hashPassword('old-password-1');
  const user = {
    id: 7,
    student_id: '2026-0001',
    full_name: 'Student One',
    login_name: null,
    role: 'STUDENT',
    is_active: 1,
    must_change_password: 0,
    get password_hash() { return passwordHash; },
  };
  const store = {
    sessions: {
      byToken: () => ({ session_id: 1, ...user }),
      touch() {},
      removeForUser() {},
      create() {},
    },
    users: {
      byId: () => user,
      setPassword: (nextHash) => { passwordHash = nextHash; },
    },
    audit: { create() {} },
    transaction: (callback) => callback(),
  };
  const app = express();
  app.use(express.json());
  app.use('/api', createAuthRouter(store));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/auth/change-password`;
  const options = {
    method: 'POST',
    headers: { cookie: 'session=test', 'content-type': 'application/json' },
  };
  try {
    const wrong = await fetch(url, {
      ...options,
      body: JSON.stringify({ currentPassword: 'wrong-password', password: 'new-password-2' }),
    });
    assert.equal(wrong.status, 400);

    const ok = await fetch(url, {
      ...options,
      body: JSON.stringify({ currentPassword: 'old-password-1', password: 'new-password-2' }),
    });
    assert.equal(ok.status, 200);
    assert.equal(verifyPassword('new-password-2', passwordHash), true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('admin can delete a single user while protecting self', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'volunteerism-admin-'));
  const dbPath = path.join(directory, 'test.sqlite');
  let store = openDatabase(dbPath);
  applyMigrations(store);
  store.db.close();
  store = openDatabase(dbPath);
  const ts = '2026-12-30T00:00:00.000Z';
  const adminId = Number(store.users.createStaff('Admin One', 'admin1', hashPassword('pw123456'), 'ADMIN', ts).lastInsertRowid);
  const evalId = Number(store.users.createStaff('Eval One', 'eval1', hashPassword('pw123456'), 'EVALUATOR', ts).lastInsertRowid);
  const studentId = Number(store.users.createStudent('2026-0001', 'Student One', hashPassword('pw123456'), ts).lastInsertRowid);
  const activityId = Number(store.activities.create(studentId, {
    activityDate: '2026-12-30',
    eventName: 'Park clean-up',
    volunteerHours: 3,
    notes: '',
  }, ts).lastInsertRowid);
  store.evaluations.create(activityId, evalId, 'APPROVED', 'Good', ts);
  store.sessions.create(adminId, hashPassword('session-token'), '2027-12-30T00:00:00.000Z', ts);

  const app = express();
  app.use(express.json());
  app.use('/api', (req, _res, next) => {
    const origByToken = store.sessions.byToken;
    store.sessions.byToken = () => ({
      session_id: 1,
      id: adminId,
      role: 'ADMIN',
      is_active: 1,
      full_name: 'Admin One',
      login_name: 'admin1',
    });
    req.restoreSession = () => { store.sessions.byToken = origByToken; };
    next();
  }, createAdminRouter(store));

  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/admin/users`;
  const headers = { cookie: 'session=test', 'content-type': 'application/json' };
  try {
    const selfDel = await fetch(`${base}/${adminId}`, { method: 'DELETE', headers });
    assert.equal(selfDel.status, 400);

    const evalDel = await fetch(`${base}/${evalId}`, { method: 'DELETE', headers });
    assert.equal(evalDel.status, 200);
    assert.equal(store.users.byId(evalId), undefined);

    const studentDel = await fetch(`${base}/${studentId}`, { method: 'DELETE', headers });
    assert.equal(studentDel.status, 200);
    assert.equal(store.users.byId(studentId), undefined);
    assert.ok(store.users.byId(adminId));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('setSessionCookie sets Secure only for HTTPS requests', () => {
  const headers = {};
  const res = { setHeader: (k, v) => { headers[k] = v; } };
  setSessionCookie(res, 'tok', { headers: { 'x-forwarded-proto': 'http' } });
  assert.equal(headers['Set-Cookie'].includes('; Secure'), false);
  setSessionCookie(res, 'tok', { headers: { 'x-forwarded-proto': 'https' } });
  assert.equal(headers['Set-Cookie'].includes('; Secure'), true);
});

test('generateRecoveryCode returns a 6-digit numeric code', () => {
  for (let i = 0; i < 20; i += 1) {
    assert.match(generateRecoveryCode(), /^\d{6}$/);
  }
});

test('GET /api/evaluator/students returns rendered hours and searches by ID or name', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'volunteerism-eval-'));
  const dbPath = path.join(directory, 'test.sqlite');
  let store = openDatabase(dbPath);
  applyMigrations(store);
  store.db.close();
  store = openDatabase(dbPath);
  const ts = '2026-12-30T00:00:00.000Z';
  const evalId = Number(store.users.createStaff('Eval One', 'eval1', hashPassword('pw123456'), 'EVALUATOR', ts).lastInsertRowid);
  const s1 = Number(store.users.createStudent('2026-1001', 'Alice Santos', hashPassword('pw123456'), ts).lastInsertRowid);
  const s2 = Number(store.users.createStudent('2026-2002', 'Bob Reyes', hashPassword('pw123456'), ts).lastInsertRowid);
  const a1 = Number(store.activities.create(s1, { activityDate: '2026-12-30', eventName: 'Clean-up', volunteerHours: 4.5, notes: '' }, ts).lastInsertRowid);
  const a2 = Number(store.activities.create(s1, { activityDate: '2026-12-30', eventName: 'Tutoring', volunteerHours: 2, notes: '' }, ts).lastInsertRowid);
  store.evaluations.updateActivityStatus(a1, 'APPROVED', ts);
  store.evaluations.updateActivityStatus(a2, 'PENDING', ts);

  const app = express();
  app.use('/api', (_req, _res, next) => {
    store.sessions.byToken = () => ({ session_id: 1, id: evalId, role: 'EVALUATOR', is_active: 1 });
    next();
  }, createEvaluatorRouter(store));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/evaluator/students`;
  const headers = { cookie: 'session=test' };
  try {
    const all = await (await fetch(base, { headers })).json();
    assert.equal(all.students.length, 2);
    assert.equal(all.students[0].full_name, 'Alice Santos');
    assert.equal(all.students[0].approved_hours, 4.5);
    assert.equal(all.students[0].submitted_hours, 6.5);
    assert.equal(all.students[0].activity_count, 2);
    assert.equal(all.students[1].approved_hours, 0);

    const byId = await (await fetch(`${base}?search=2002`, { headers })).json();
    assert.equal(byId.students.length, 1);
    assert.equal(byId.students[0].student_id, '2026-2002');

    const byName = await (await fetch(`${base}?search=Alice`, { headers })).json();
    assert.equal(byName.students.length, 1);
    assert.equal(byName.students[0].id, s1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('notifyPendingCount broadcasts pending count to evaluator streams', () => {
  const chunks = [];
  const remove = addEvaluatorStream({ write: (chunk) => chunks.push(chunk) });
  try {
    const count = notifyPendingCount({ activities: { statsAll: () => ({ pending: 3 }) } });
    assert.equal(count, 3);
    assert.deepEqual(chunks, ['data: {"count":3}\n\n']);
  } finally {
    remove();
  }
});
