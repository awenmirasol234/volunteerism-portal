import { createHash } from 'node:crypto';

const SQL = {
  enableForeignKeys: 'PRAGMA foreign_keys = ON',
  begin: 'BEGIN',
  commit: 'COMMIT',
  rollback: 'ROLLBACK',
  migrationsTable: `
    CREATE TABLE IF NOT EXISTS _migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `,
};

const hashMigration = (sql) => createHash('sha256').update(sql).digest('hex');

export function createQueryStore(db) {
  db.exec(SQL.enableForeignKeys);
  db.exec(SQL.migrationsTable);
  db = new Proxy(db, {
    get(target, property) {
      if (property === 'prepare') {
        return (sql) => {
          try {
            return target.prepare(sql);
          } catch (error) {
            if (!String(error.message).includes('no such table')) throw error;
            return {
              get: () => { throw error; },
              all: () => { throw error; },
              run: () => { throw error; },
            };
          }
        };
      }
      const value = Reflect.get(target, property);
      if (typeof value === 'function') return value.bind(target);
      return value;
    },
  });

  const statements = {
    migration: {
      applied: db.prepare('SELECT version, name, checksum, applied_at FROM _migrations ORDER BY version'),
      record: db.prepare('INSERT INTO _migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)'),
    },
    users: {
      byId: db.prepare(`
        SELECT id, student_id, full_name, login_name, password_hash, role,
          is_active, must_change_password, created_at, updated_at
        FROM users WHERE id = ?
      `),
      byLogin: db.prepare(`
        SELECT id, student_id, full_name, login_name, password_hash, role,
          is_active, must_change_password, created_at, updated_at
        FROM users
        WHERE student_id = ? OR login_name = ?
        LIMIT 1
      `),
      createStudent: db.prepare(`
        INSERT INTO users
          (student_id, full_name, password_hash, role, created_at, updated_at)
        VALUES (?, ?, ?, 'STUDENT', ?, ?)
      `),
      createStaff: db.prepare(`
        INSERT INTO users
          (full_name, login_name, password_hash, role, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `),
      updateProfile: db.prepare(`
        UPDATE users SET full_name = ?, updated_at = ? WHERE id = ?
      `),
      setPassword: db.prepare(`
        UPDATE users SET password_hash = ?, must_change_password = ?, updated_at = ?
        WHERE id = ?
      `),
      setActive: db.prepare(`
        UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?
      `),
      list: db.prepare(`
        SELECT id, student_id, full_name, login_name, role, is_active,
          must_change_password, created_at, updated_at
        FROM users
        WHERE (? = '' OR full_name LIKE ? OR COALESCE(student_id, '') LIKE ?
          OR COALESCE(login_name, '') LIKE ?)
          AND (? = '' OR role = ?)
          AND (? = '' OR is_active = ?)
        ORDER BY created_at DESC
        LIMIT ? OFFSET ?
      `),
      roleCounts: db.prepare(`
        SELECT role, COUNT(*) AS count FROM users GROUP BY role
      `),
      remove: db.prepare('DELETE FROM users WHERE id = ?'),
      studentsWithHours: db.prepare(`
        SELECT u.id, u.student_id, u.full_name, u.is_active,
          COALESCE(SUM(CASE WHEN a.status = 'APPROVED' THEN a.volunteer_hours ELSE 0 END), 0) AS approved_hours,
          COALESCE(SUM(a.volunteer_hours), 0) AS submitted_hours,
          COUNT(a.id) AS activity_count
        FROM users u
        LEFT JOIN activities a ON a.student_id = u.id
        WHERE u.role = 'STUDENT' AND u.is_active = 1
          AND (? = '' OR u.full_name LIKE ? OR COALESCE(u.student_id, '') LIKE ?)
        GROUP BY u.id
        ORDER BY approved_hours DESC, u.full_name ASC
        LIMIT ? OFFSET ?
      `),
    },
    recovery: {
      invalidate: db.prepare(`
        UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL
      `),
      create: db.prepare(`
        INSERT INTO recovery_codes (user_id, code_hash, expires_at, created_at)
        VALUES (?, ?, ?, ?)
      `),
      active: db.prepare(`
        SELECT id, user_id, code_hash, expires_at FROM recovery_codes
        WHERE user_id = ? AND used_at IS NULL AND expires_at > ?
        ORDER BY created_at DESC LIMIT 1
      `),
      use: db.prepare(`
        UPDATE recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL
      `),
    },
    sessions: {
      create: db.prepare(`
        INSERT INTO sessions (user_id, token_hash, expires_at, created_at, last_seen_at)
        VALUES (?, ?, ?, ?, ?)
      `),
      byToken: db.prepare(`
        SELECT s.id AS session_id, s.expires_at, u.id, u.student_id, u.full_name,
          u.login_name, u.password_hash, u.role, u.is_active, u.must_change_password,
          u.created_at, u.updated_at
        FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ?
      `),
      touch: db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?'),
      remove: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
      removeForUser: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    },
    activities: {
      byId: db.prepare(`
        SELECT a.id, a.student_id, a.activity_date, a.event_name,
          a.volunteer_hours, a.notes, a.status, a.photo_status, a.photo_error,
          a.submitted_at, a.updated_at, u.full_name AS student_name,
          u.student_id AS student_number,
          (SELECT COUNT(*) FROM photos p WHERE p.activity_id = a.id) AS photo_count
        FROM activities a JOIN users u ON u.id = a.student_id
        WHERE a.id = ?
      `),
      listByStudent: db.prepare(`
        SELECT a.id, a.activity_date, a.event_name, a.volunteer_hours,
          a.notes, a.status, a.photo_status, a.photo_error, a.submitted_at, a.updated_at,
          (SELECT COUNT(*) FROM photos p WHERE p.activity_id = a.id) AS photo_count
        FROM activities a
        WHERE a.student_id = ?
        ORDER BY a.submitted_at DESC
      `),
      create: db.prepare(`
        INSERT INTO activities
          (student_id, activity_date, event_name, volunteer_hours, notes,
           status, photo_status, submitted_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)
      `),
      update: db.prepare(`
        UPDATE activities
        SET activity_date = ?, event_name = ?, volunteer_hours = ?,
          notes = ?, status = 'PENDING', updated_at = ?
        WHERE id = ? AND status IN ('PENDING', 'REVISION_REQUESTED')
      `),
      setPhotoStatus: db.prepare(`
        UPDATE activities
        SET photo_status = ?, photo_error = ?, updated_at = ?
        WHERE id = ?
      `),
      remove: db.prepare(`
        DELETE FROM activities
        WHERE id = ? AND status IN ('PENDING', 'REVISION_REQUESTED')
      `),
      forEvaluator: db.prepare(`
        SELECT a.id, a.activity_date, a.event_name, a.volunteer_hours,
          a.notes, a.status, a.photo_status, a.photo_error, a.submitted_at, a.updated_at,
          u.full_name AS student_name, u.student_id AS student_number,
          (SELECT COUNT(*) FROM photos p WHERE p.activity_id = a.id) AS photo_count
        FROM activities a JOIN users u ON u.id = a.student_id
        WHERE (? = '' OR u.student_id LIKE ? OR u.full_name LIKE ?
          OR a.event_name LIKE ?)
          AND a.photo_status = 'READY'
          AND (? = '' OR a.activity_date = ?)
          AND (? = '' OR a.status = ?)
        ORDER BY CASE a.status
          WHEN 'PENDING' THEN 0
          WHEN 'REVISION_REQUESTED' THEN 1
          WHEN 'APPROVED' THEN 2
          ELSE 3 END, a.submitted_at DESC
        LIMIT ? OFFSET ?
      `),
      allForAdmin: db.prepare(`
        SELECT a.id, a.activity_date, a.event_name, a.volunteer_hours,
          a.notes, a.status, a.photo_status, a.photo_error, a.submitted_at, a.updated_at,
          u.full_name AS student_name, u.student_id AS student_number,
          (SELECT COUNT(*) FROM photos p WHERE p.activity_id = a.id) AS photo_count
        FROM activities a JOIN users u ON u.id = a.student_id
        WHERE (? = '' OR u.student_id LIKE ? OR u.full_name LIKE ?
          OR a.event_name LIKE ?)
          AND a.photo_status = 'READY'
          AND (? = '' OR a.status = ?)
        ORDER BY a.submitted_at DESC
        LIMIT ? OFFSET ?
      `),
      statsForStudent: db.prepare(`
        SELECT COUNT(*) AS total_activities,
          COALESCE(SUM(volunteer_hours), 0) AS submitted_hours,
          COALESCE(SUM(CASE WHEN status = 'APPROVED' THEN volunteer_hours ELSE 0 END), 0)
            AS approved_hours,
          SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS pending,
          SUM(CASE WHEN status = 'APPROVED' THEN 1 ELSE 0 END) AS approved,
          SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected,
          SUM(CASE WHEN status = 'REVISION_REQUESTED' THEN 1 ELSE 0 END) AS revisions
        FROM activities WHERE student_id = ?
      `),
      statsAll: db.prepare(`
        SELECT COUNT(*) AS total_submissions,
          SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS pending,
          SUM(CASE WHEN status = 'APPROVED' THEN 1 ELSE 0 END) AS approved,
          SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected,
          SUM(CASE WHEN status = 'REVISION_REQUESTED' THEN 1 ELSE 0 END) AS revisions,
          COALESCE(SUM(CASE WHEN status = 'APPROVED' THEN volunteer_hours ELSE 0 END), 0)
            AS approved_hours
        FROM activities
        WHERE photo_status = 'READY'
      `),
    },
    photos: {
      byActivity: db.prepare(`
        SELECT id, activity_id, storage_name, original_name, mime_type, file_size, created_at
        FROM photos WHERE activity_id = ? ORDER BY id
      `),
      byId: db.prepare(`
        SELECT p.id, p.activity_id, p.storage_name, p.original_name, p.mime_type, p.file_size
        FROM photos p WHERE p.id = ?
      `),
      create: db.prepare(`
        INSERT INTO photos
          (activity_id, storage_name, original_name, mime_type, file_size, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `),
      removeForActivity: db.prepare('DELETE FROM photos WHERE activity_id = ?'),
      byUser: db.prepare(`
        SELECT p.id, p.activity_id, p.storage_name
        FROM photos p JOIN activities a ON a.id = p.activity_id
        WHERE a.student_id = ?
      `),
    },
    photoJobs: {
      byId: db.prepare(`
        SELECT id, activity_id, files_json, replace_existing, created_at
        FROM photo_jobs WHERE id = ?
      `),
      byActivity: db.prepare(`
        SELECT id, activity_id, files_json, replace_existing, created_at
        FROM photo_jobs WHERE activity_id = ?
      `),
      byUser: db.prepare(`
        SELECT j.id, j.activity_id, j.files_json
        FROM photo_jobs j JOIN activities a ON a.id = j.activity_id
        WHERE a.student_id = ?
      `),
      pending: db.prepare(`
        SELECT id, activity_id, files_json, replace_existing, created_at
        FROM photo_jobs ORDER BY id
      `),
      create: db.prepare(`
        INSERT INTO photo_jobs (activity_id, files_json, replace_existing, created_at)
        VALUES (?, ?, ?, ?)
      `),
      remove: db.prepare('DELETE FROM photo_jobs WHERE id = ?'),
    },
    evaluations: {
      create: db.prepare(`
        INSERT INTO evaluations (activity_id, evaluator_id, status, remarks, created_at)
        VALUES (?, ?, ?, ?, ?)
      `),
      history: db.prepare(`
        SELECT e.id, e.activity_id, e.status, e.remarks, e.created_at,
          u.full_name AS evaluator_name, u.login_name AS evaluator_login
        FROM evaluations e JOIN users u ON u.id = e.evaluator_id
        WHERE e.activity_id = ? ORDER BY e.created_at DESC
      `),
      updateActivityStatus: db.prepare(`
        UPDATE activities SET status = ?, updated_at = ? WHERE id = ?
      `),
      recent: db.prepare(`
        SELECT e.id, e.activity_id, e.status, e.remarks, e.created_at,
          u.full_name AS evaluator_name, a.event_name, s.full_name AS student_name
        FROM evaluations e
        JOIN users u ON u.id = e.evaluator_id
        JOIN activities a ON a.id = e.activity_id
        JOIN users s ON s.id = a.student_id
        ORDER BY e.created_at DESC LIMIT ? OFFSET ?
      `),
      removeByEvaluator: db.prepare('DELETE FROM evaluations WHERE evaluator_id = ?'),
    },
    audit: {
      create: db.prepare(`
        INSERT INTO audit_logs
          (actor_user_id, action, entity_type, entity_id, details, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `),
      list: db.prepare(`
        SELECT l.id, l.action, l.entity_type, l.entity_id, l.details, l.created_at,
          u.full_name AS actor_name
        FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_user_id
        ORDER BY l.created_at DESC LIMIT ? OFFSET ?
      `),
    },
  };

  const store = {
    db,
    ensureMigrationsTable() {
      db.exec(SQL.migrationsTable);
    },
    appliedMigrations() {
      return statements.migration.applied.all();
    },
    recordMigration(version, name, checksum, appliedAt) {
      return statements.migration.record.run(version, name, checksum, appliedAt);
    },
    migrationChecksum(sql) {
      return hashMigration(sql);
    },
    transaction(callback) {
      db.exec(SQL.begin);
      try {
        const value = callback();
        db.exec(SQL.commit);
        return value;
      } catch (error) {
        try {
          db.exec(SQL.rollback);
        } catch {
          // Preserve the original database error.
        }
        throw error;
      }
    },
    users: {
      byId: (id) => statements.users.byId.get(id),
      byLogin: (value) => statements.users.byLogin.get(value, value),
      createStudent: (studentId, fullName, passwordHash, now) =>
        statements.users.createStudent.run(studentId, fullName, passwordHash, now, now),
      createStaff: (fullName, loginName, passwordHash, role, now) =>
        statements.users.createStaff.run(fullName, loginName, passwordHash, role, now, now),
      updateProfile: (fullName, id, now) => statements.users.updateProfile.run(fullName, now, id),
      setPassword: (hash, forceChange, id, now) =>
        statements.users.setPassword.run(hash, Number(Boolean(forceChange)), now, id),
      setActive: (active, id, now) => statements.users.setActive.run(Number(Boolean(active)), now, id),
      list({ search = '', role = '', active = '', limit = 50, offset = 0 } = {}) {
        const like = `%${search}%`;
        let activeValue = 0;
        if (active === 'active') activeValue = 1;
        return statements.users.list.all(
          search, like, like, like, role, role, active, activeValue, limit, offset,
        );
      },
      roleCounts: () => statements.users.roleCounts.all(),
      remove: (id) => statements.users.remove.run(id),
      studentsWithHours: ({ search = '', limit = 50, offset = 0 } = {}) => {
        const like = `%${search}%`;
        return statements.users.studentsWithHours.all(search, like, like, limit, offset);
      },
    },
    recovery: {
      invalidate: (userId, now) => statements.recovery.invalidate.run(now, userId),
      create: (userId, hash, expiresAt, now) =>
        statements.recovery.create.run(userId, hash, expiresAt, now),
      active: (userId, now) => statements.recovery.active.get(userId, now),
      use: (id, now) => statements.recovery.use.run(now, id),
    },
    sessions: {
      create: (userId, hash, expiresAt, now) =>
        statements.sessions.create.run(userId, hash, expiresAt, now, now),
      byToken: (hash, now) => statements.sessions.byToken.get(hash, now),
      touch: (id, now) => statements.sessions.touch.run(now, id),
      remove: (hash) => statements.sessions.remove.run(hash),
      removeForUser: (userId) => statements.sessions.removeForUser.run(userId),
    },
    activities: {
      byId: (id) => statements.activities.byId.get(id),
      listByStudent: (studentId) => statements.activities.listByStudent.all(studentId),
      create: (studentId, fields, now) => statements.activities.create.run(
        studentId, fields.activityDate, fields.eventName, fields.volunteerHours,
        fields.notes, 'PROCESSING', now, now,
      ),
      update: (id, fields, now) => statements.activities.update.run(
        fields.activityDate, fields.eventName, fields.volunteerHours,
        fields.notes, now, id,
      ),
      remove: (id) => statements.activities.remove.run(id),
      setPhotoStatus: (id, status, error, now) =>
        statements.activities.setPhotoStatus.run(status, error, now, id),
      forEvaluator({ search = '', date = '', status = '', limit = 50, offset = 0 } = {}) {
        const like = `%${search}%`;
        return statements.activities.forEvaluator.all(
          search, like, like, like, date, date, status, status, limit, offset,
        );
      },
      allForAdmin({ search = '', status = '', limit = 50, offset = 0 } = {}) {
        const like = `%${search}%`;
        return statements.activities.allForAdmin.all(
          search, like, like, like, status, status, limit, offset,
        );
      },
      statsForStudent: (id) => statements.activities.statsForStudent.get(id),
      statsAll: () => statements.activities.statsAll.get(),
    },
    photos: {
      byActivity: (activityId) => statements.photos.byActivity.all(activityId),
      byId: (id) => statements.photos.byId.get(id),
      create: (activityId, photo, now) => statements.photos.create.run(
        activityId, photo.storageName, photo.originalName, photo.mimeType,
        photo.fileSize, now,
      ),
      removeForActivity: (activityId) => statements.photos.removeForActivity.run(activityId),
      byUser: (userId) => statements.photos.byUser.all(userId),
    },
    photoJobs: {
      byId: (id) => statements.photoJobs.byId.get(id),
      byActivity: (activityId) => statements.photoJobs.byActivity.all(activityId),
      byUser: (userId) => statements.photoJobs.byUser.all(userId),
      pending: () => statements.photoJobs.pending.all(),
      create: (activityId, files, replaceExisting, createdAt) =>
        statements.photoJobs.create.run(
          activityId, JSON.stringify(files), Number(Boolean(replaceExisting)), createdAt,
        ),
      remove: (id) => statements.photoJobs.remove.run(id),
    },
    evaluations: {
      create: (activityId, evaluatorId, status, remarks, now) =>
        statements.evaluations.create.run(activityId, evaluatorId, status, remarks, now),
      history: (activityId) => statements.evaluations.history.all(activityId),
      updateActivityStatus: (activityId, status, now) =>
        statements.evaluations.updateActivityStatus.run(status, now, activityId),
      recent: (limit = 50, offset = 0) => statements.evaluations.recent.all(limit, offset),
      removeByEvaluator: (evaluatorId) => statements.evaluations.removeByEvaluator.run(evaluatorId),
    },
    audit: {
      create: (actorId, action, entityType, entityId, details, now) =>
        statements.audit.create.run(actorId, action, entityType, entityId, details, now),
      list: (limit = 50, offset = 0) => statements.audit.list.all(limit, offset),
    },
  };

  return store;
}
