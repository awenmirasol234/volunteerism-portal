import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openMigrationDatabase } from './db/connection.js';

const migrationsDirectory = path.resolve('backend/migrations');
const MIGRATIONS_TABLE = `
  CREATE TABLE IF NOT EXISTS _migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )
`;
const legacyChecksums = {
  '001_initial_schema.sql': [
    'd7391dc56fd25a171efffdd4c3eede34d4f6687ad2995ed8dee26401f60e83b2',
  ],
};

export function loadMigrations(directory = migrationsDirectory) {
  const files = readdirSync(directory, { withFileTypes: true });
  const sqlFiles = files.filter((file) => file.isFile() && file.name.endsWith('.sql'));
  const invalid = sqlFiles.find((file) => !/^\d+_[a-z0-9][a-z0-9_-]*\.sql$/i.test(file.name));
  if (invalid) throw new Error(`Invalid migration filename: ${invalid.name}`);

  const loaded = sqlFiles.map((file) => {
    const match = file.name.match(/^(\d+)_([a-z0-9][a-z0-9_-]*)\.sql$/i);
    return {
      version: Number(match[1]),
      name: match[2],
      filename: file.name,
      sql: readFileSync(path.join(directory, file.name), 'utf8'),
    };
  });
  loaded.sort((left, right) => left.version - right.version);
  const versions = new Set();
  for (const migration of loaded) {
    if (versions.has(migration.version)) {
      throw new Error(`Duplicate migration version: ${migration.version}`);
    }
    versions.add(migration.version);
  }
  return loaded;
}

export function migrationState(store, migrations = loadMigrations()) {
  const applied = new Map(store.appliedMigrations().map((item) => [item.version, item]));
  return migrations.map((migration) => {
    const record = applied.get(migration.version);
    const checksum = store.migrationChecksum(migration.sql);
    const legacy = legacyChecksums[migration.filename] || [];
    const matchesLegacy = record && legacy.includes(record.checksum);
    return {
      ...migration,
      checksum,
      applied: Boolean(record),
      modified: Boolean(record && record.checksum !== checksum && !matchesLegacy),
    };
  });
}

export function assertMigrationsCurrent(store, migrations = loadMigrations()) {
  const state = migrationState(store, migrations);
  const modified = state.find((item) => item.modified);
  if (modified) {
    throw new Error(`Applied migration ${modified.version} (${modified.name}) was modified`);
  }
  const pending = state.find((item) => !item.applied);
  if (pending) {
    throw new Error(`Pending migration ${pending.version} (${pending.name}); run npm run db:migrate`);
  }
  return state;
}

export function applyMigrations(store, migrations = loadMigrations()) {
  const state = migrationState(store, migrations);
  const modified = state.find((item) => item.modified);
  if (modified) {
    throw new Error(`Applied migration ${modified.version} (${modified.name}) was modified`);
  }
  for (const migration of state.filter((item) => !item.applied)) {
    store.transaction(() => {
      store.db.exec(migration.sql);
      store.recordMigration(
        migration.version,
        migration.name,
        migration.checksum,
        new Date().toISOString(),
      );
    });
  }
  return migrationState(store, migrations);
}

function migrationStore(db) {
  db.exec(MIGRATIONS_TABLE);
  const applied = db.prepare('SELECT version, name, checksum, applied_at FROM _migrations ORDER BY version');
  const record = db.prepare('INSERT INTO _migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)');
  return {
    db,
    appliedMigrations: () => applied.all(),
    recordMigration: (version, name, checksum, appliedAt) =>
      record.run(version, name, checksum, appliedAt),
    migrationChecksum: (sql) => createHash('sha256').update(sql).digest('hex'),
    transaction(callback) {
      db.exec('BEGIN');
      try {
        const value = callback();
        db.exec('COMMIT');
        return value;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

export function migrate({ status = false } = {}) {
  const db = openMigrationDatabase();
  try {
    const store = migrationStore(db);
    const migrations = loadMigrations();
    const state = migrationState(store, migrations);

    if (status) {
      for (const migration of state) {
        let label = 'pending';
        if (migration.applied) label = 'applied';
        if (migration.modified) label = 'modified';
        console.log(`${migration.version}\t${migration.name}\t${label}`);
      }
      return;
    }
    for (const migration of state.filter((item) => !item.applied)) {
      store.transaction(() => {
        store.db.exec(migration.sql);
        store.recordMigration(
          migration.version,
          migration.name,
          migration.checksum,
          new Date().toISOString(),
        );
      });
      console.log(`Applied migration ${migration.version}: ${migration.name}`);
    }
  } finally {
    db.close();
  }
}

const currentFile = fileURLToPath(import.meta.url);
let invokedFile = '';
if (process.argv[1]) invokedFile = path.resolve(process.argv[1]);

if (currentFile === invokedFile) {
  try {
    migrate({ status: process.argv.includes('--status') });
  } catch (error) {
    console.error(`Migration failed: ${error.message}`);
    process.exitCode = 1;
  }
}
