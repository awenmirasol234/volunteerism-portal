ALTER TABLE activities ADD COLUMN photo_status TEXT NOT NULL DEFAULT 'READY'
  CHECK (photo_status IN ('READY', 'PROCESSING', 'FAILED'));
ALTER TABLE activities ADD COLUMN photo_error TEXT NOT NULL DEFAULT '';

CREATE TABLE photo_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  files_json TEXT NOT NULL,
  replace_existing INTEGER NOT NULL DEFAULT 0 CHECK (replace_existing IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE INDEX idx_photo_jobs_activity ON photo_jobs(activity_id);
