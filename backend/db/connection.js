import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createQueryStore } from './queries.js';

const dataDirectory = path.resolve('backend/data');
mkdirSync(dataDirectory, { recursive: true });

export function openDatabase(file = path.join(dataDirectory, 'volunteerism.sqlite')) {
  const db = new DatabaseSync(file);
  return createQueryStore(db);
}

export function openMigrationDatabase(file = path.join(dataDirectory, 'volunteerism.sqlite')) {
  return new DatabaseSync(file);
}
