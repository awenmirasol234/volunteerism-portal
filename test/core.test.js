import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/db/connection.js';
import { applyMigrations, migrationState } from '../backend/migrate.js';
import { hashPassword, verifyPassword } from '../backend/auth.js';
import { cleanActivityFields } from '../backend/validation.js';

test('migrations apply once and report current state', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'volunteerism-'));
  const store = openDatabase(path.join(directory, 'test.sqlite'));
  try {
    assert.equal(migrationState(store)[0].applied, false);
    applyMigrations(store);
    const state = migrationState(store);
    assert.equal(state[0].applied, true);
    assert.equal(state[0].modified, false);
    applyMigrations(store);
    assert.equal(store.appliedMigrations().length, 1);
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
