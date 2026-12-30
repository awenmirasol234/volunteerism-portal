# Student Volunteerism Documentation and Evaluation System

## 1. Scope

Build a responsive web application for documenting, reviewing, and evaluating
student volunteerism activities.

The system has three roles:

- **Student:** manages their account and volunteerism activities.
- **Evaluator:** reviews and evaluates submitted activities.
- **Admin:** manages users and all system records.

The repository is currently empty apart from `AGENTS.md`, so this is a
greenfield implementation.

## 2. Agreed Technology

- **Frontend:** Vite with vanilla JavaScript, HTML, and CSS.
- **Backend:** Node.js with Express.
- **Database:** SQLite using Node's built-in `node:sqlite` module.
- **Runtime:** Node.js 26+.
- **Authentication:** HTTP-only session cookies implemented with Node's
  built-in `node:crypto` and SQLite-backed sessions.
- **Password hashing:** Node's built-in `crypto.scrypt`.
- **Photo storage:** Private files on the server filesystem, referenced from
  SQLite and served only through authorized backend endpoints.

### External dependencies

Keep dependencies minimal:

- `vite` for frontend development and production builds.
- `express` for the HTTP API and static serving.
- `multer` for secure `multipart/form-data` photo uploads.
- `sharp` for server-side image compression and resizing.

Avoid React, TypeScript, Prisma, bcrypt, `express-session`,
`cookie-parser`, CORS middleware, and other packages when equivalent built-in
or small local implementations are sufficient. Do not add runtime icon or font
packages; use self-hosted assets.

## 3. Application Structure

Use one repository with separate frontend and backend areas:

```text
frontend/
  index.html
  src/
    main.js
    api.js
    auth.js
    router.js
    pages/
    components/
    assets/
      icons/
      fonts/
    styles/

backend/
  server.js
  constants.js
  db/
    connection.js
    queries.js
  migrate.js
  migrations/
    001_initial_schema.sql
  auth.js
  permissions.js
  validation.js
  uploads.js
  routes/
    index.js
    helpers.js
    auth.js
    activities.js
    evaluator.js
    admin.js
  storage/
    temp/
    photos/
```

The production Express server serves the Vite build and the API from the same
origin. During development, Vite proxies `/api` requests to Express, avoiding
the need for CORS configuration.

## 4. Custom Database Migrations

Use a small custom migration runner instead of an ORM or migration package.
The runner will use Node's built-in `node:sqlite`, `node:fs`, and `node:path`
modules. Runtime SQL is centralized in `backend/db/queries.js`; versioned
schema SQL is stored as migration files.

### Central SQL module

`backend/db/queries.js` contains all runtime SQL:

- Prepared application statements grouped by domain:
  - users
  - sessions
  - recovery codes
  - activities
  - photos
  - evaluations
  - dashboards
  - audit logs

Application routes, services, and authentication must not contain inline SQL.
Migration SQL belongs only in `backend/migrations/*.sql`.

Export a query factory that accepts the SQLite connection and returns prepared
statements. Use named query functions or grouped statement objects so callers
do not need to know SQL details.

Use parameterized placeholders for values. Dynamic sorting and filtering must
use explicit allowlists rather than string concatenation.

### Migration files

Store forward-only migrations in the migrations directory:

```text
backend/migrations/
  001_initial_schema.sql
  002_add_example_field.sql
```

Filenames must use an increasing numeric prefix followed by an underscore and
a descriptive name. Migration files contain SQL only and must not manage their
own transactions; the runner wraps each migration in a SQLite transaction.

### Migration tracking

Create an internal `_migrations` table containing:

- `version`
- `name`
- `checksum`
- `applied_at`

The migration runner will:

1. Discover migration files from `backend/migrations/`.
2. Validate filenames and unique, increasing versions.
3. Compare each applied migration's checksum with its current file contents.
4. Stop with an error if an applied migration was modified.
5. Run each pending migration in its own transaction.
6. Record successful migrations in `_migrations`.

Already-applied migrations are skipped. A failed migration is rolled back and
is not recorded as applied.

### Migration commands

Add these npm scripts:

- `npm run db:migrate` — apply all pending migrations.

Use `node backend/migrate.js --status` to show applied and pending migrations.

The server must not silently alter the schema. Startup should check for pending
migrations and display a clear error instructing the operator to run
`npm run db:migrate`.

Migrations are forward-only. Automatic rollback or destructive migration
generation is out of scope; corrective changes must be added as a new
migration.

### Migration tests

Test that the runner:

- Applies migrations in version order.
- Does not reapply completed migrations.
- Rolls back a failed migration.
- Detects duplicate or invalid migration versions.
- Detects modified applied migration SQL through checksums.
- Reports applied and pending migrations correctly.
- Confirms application queries are created as prepared statements from the
  central query module.
- Detects malformed migration filenames.

All future schema changes must add a new SQL file to `backend/migrations/`;
applied migration files must not be edited.

If an already-applied migration must receive a non-functional formatting
cleanup, the runner may include an explicit legacy checksum allowance for that
file. Future edits to the cleaned file remain protected by checksum checks.

## 5. Data Model

### `users`

- `id`
- `student_id` nullable and unique for students
- `full_name`
- `login_name` for evaluator/admin accounts
- `password_hash`
- `role`: `ADMIN`, `EVALUATOR`, or `STUDENT`
- `is_active`
- `must_change_password`
- `created_at`
- `updated_at`

Students authenticate using Student ID. Staff accounts authenticate using the
admin-assigned login name.

### `recovery_codes`

- `id`
- `user_id`
- `code_hash`
- `expires_at`
- `used_at`
- `created_at`

Only the hash is stored. A newly generated code invalidates previous active
codes.

### `sessions`

- `id`
- `user_id`
- `token_hash`
- `expires_at`
- `created_at`
- `last_seen_at`

Only a hash of the session token is stored. Sessions are invalidated when the
account is deactivated or the user logs out.

### `activities`

- `id`
- `student_id`
- `activity_date`
- `event_name`
- `volunteer_hours`
- `description` nullable
- `notes` nullable
- `status`: `PENDING`, `APPROVED`, `REJECTED`, or `REVISION_REQUESTED`
- `submitted_at`
- `updated_at`

Students may edit activities with `PENDING` or `REVISION_REQUESTED` status.
Activities that have been approved or rejected are locked.

### `photos`

- `id`
- `activity_id`
- `storage_name`
- `original_name`
- `mime_type`
- `file_size`
- `created_at`

Files contain only the final compressed image. Generated storage names are used
and files are not placed in the public web root. `original_name` is retained
only as display metadata; the original upload is not retained.

### `evaluations`

- `id`
- `activity_id`
- `evaluator_id`
- `status`
- `remarks`
- `created_at`

Every evaluation action creates a history row. The activity's current status
is updated in the same database transaction.

### `audit_logs`

- `id`
- `actor_user_id` nullable
- `action`
- `entity_type`
- `entity_id`
- `details`
- `created_at`

Record account changes, activation/deactivation, password resets, activity
reviews, and other important administrative or evaluation actions. Never log
passwords or recovery codes.

## 6. Authentication and Recovery

### Registration

Required student fields:

- Student ID
- Full Name
- Password

Registration validates required fields and rejects duplicate Student IDs.
Passwords are salted and hashed with `crypto.scrypt`.

After registration, generate a one-time recovery code and display it once with
clear instructions to save it securely.

### Login

1. Validate credentials.
2. Reject inactive accounts.
3. Create a random session token.
4. Store only its hash in SQLite.
5. Set an HTTP-only, `SameSite=Lax` cookie.
6. If `must_change_password` is set, route the user to the password-change
   page before allowing normal application access.

Use `Secure` cookies in production.

### Password recovery

- A user can enter their account identifier and recovery code.
- Recovery codes expire and can be used only once.
- A successful recovery-code reset invalidates existing sessions.
- If the user has no recovery code, they must request an administrator reset.
- When an admin resets a student account, the temporary password is the
  student's Student ID and `must_change_password` is set.
- The student must choose a new password at the next login.

The Student ID temporary password is intentionally required by the agreed
workflow, but is weaker than a randomly generated temporary password.

## 7. Authorization

Authorization must be enforced in backend route handlers, not only in the
frontend.

- **Student:** may read and modify only their own account and activities.
- **Evaluator:** may read student lists, activities, and private photos; may
  create evaluations; may not manage accounts.
- **Admin:** may access all users, activities, photos, evaluations, and audit
  records.
- **Inactive users:** cannot create sessions or use protected endpoints.

Every activity, photo, evaluation, and user lookup must check ownership or
role before returning data.

## 8. Photo Uploads

Compression happens on the server after the upload is received. The frontend
does not need to compress images before sending them.

Use `multer` for multipart parsing and temporary storage, then use `sharp` to
create the final local image:

1. Receive each upload into `backend/storage/temp/`.
2. Validate the claimed MIME type, file signature, and input size.
3. Decode the image with `sharp`.
4. Auto-rotate according to the image orientation.
5. Resize to a maximum dimension of 1920px without enlarging smaller images.
6. Encode as compressed WebP with an initial quality of 82.
7. Save only the generated file in `backend/storage/photos/`.
8. Store the final filename, MIME type, and compressed file size in SQLite.
9. Delete the temporary original after successful processing.

If compression or database insertion fails, delete both the temporary file and
any generated final file. The original upload must never remain in permanent
server storage.

Server-side validation must still:

- Accept JPEG, PNG, and WebP.
- Reject unsupported formats and invalid file signatures.
- Use a reasonable original-upload size limit, initially 10 MB.
- Limit photos per activity to a reasonable default, initially 10.
- Generate random filenames and prevent path traversal.
- Store uploads outside the public directory.
- Delete replaced or removed compressed files only after the database operation
  succeeds.
- Serve photos through an authorization-checked endpoint.

The frontend displays previews using object URLs and lets students remove
selected images before uploading. Frontend checks are for user experience only;
the backend remains authoritative.

## 9. Backend API

### Public endpoints

- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/logout`
- `POST /api/auth/recover`
- `POST /api/auth/change-password`

### Current-user endpoints

- `GET /api/me`
- `PATCH /api/me`

### Student endpoints

- `GET /api/student/dashboard`
- `GET /api/activities`
- `POST /api/activities`
- `GET /api/activities/:id`
- `PATCH /api/activities/:id`
- `DELETE /api/activities/:id`
- `GET /api/activities/:id/photos/:photoId`

### Evaluator endpoints

- `GET /api/evaluator/dashboard`
- `GET /api/evaluator/students`
- `GET /api/evaluator/submissions`
- `GET /api/evaluator/submissions/:id`
- `POST /api/evaluator/submissions/:id/evaluations`
- `GET /api/evaluator/evaluations`

### Admin endpoints

- `GET /api/admin/dashboard`
- `GET /api/admin/users`
- `POST /api/admin/users`
- `GET /api/admin/users/:id`
- `PATCH /api/admin/users/:id`
- `POST /api/admin/users/:id/reset-password`
- `GET /api/admin/activities`
- `GET /api/admin/evaluations`
- `GET /api/admin/audit-logs`

All SQL is defined in `backend/db/queries.js`; route and service files must
use the prepared query API rather than contain SQL strings.

## 10. Frontend Pages

### Public

- Login
- Student registration
- Recovery-code password reset
- Forced password change

### Student

- Dashboard
- My profile
- My activities
- Add activity
- Edit activity
- Activity details
- Evaluation results

### Evaluator

- Dashboard
- Student list
- Submission list with filters
- Submission details and private photo gallery
- Evaluation form
- Evaluation history

### Admin

- Dashboard
- User management
- Student management
- Evaluator management
- Volunteerism records
- Evaluation records
- Audit log

Use a shared shell with role-specific navigation. On mobile, navigation
collapses into a usable menu and tables become stacked cards or horizontally
scrollable regions.

### Shared usability rules

- Give each page one clear primary action.
- Keep role-specific navigation limited to the tasks that role performs.
- Show loading, empty, success, and error states for every data-driven view.
- Use plain-language labels instead of internal status names where possible.
- Keep the current role and active navigation item visible.
- Preserve user-entered form values when validation fails.
- Confirm destructive actions and clearly explain the result of account
  changes or evaluation actions.
- Use responsive layouts that remain usable on small screens without hiding
  required actions.
- Support keyboard navigation, visible focus, descriptive labels, sufficient
  color contrast, and reduced-motion preferences.

### Student workflow

Primary flow:

```text
Dashboard → Add Activity → Activity Details → Add Photos → Review → Submit
```

- Put **Add Activity** at the top of the dashboard and activity list.
- Use a focused form with inline validation for date, event, and hours.
- Show photo previews immediately and provide remove/retry controls.
- Show a review summary before the activity is submitted.
- List activities as cards on small screens and tables on larger screens.
- Display status as plain language:
  - Waiting for review
  - Approved
  - Rejected
  - Changes requested
- Provide direct edit access for pending or revision-requested activities.
- Show evaluator remarks beside the current status.
- Make approved and rejected activities read-only.

### Evaluator workflow

Primary flow:

```text
Dashboard → Pending Queue → Submission Details → Evaluate → Next Submission
```

- Make pending submissions the primary dashboard content.
- Keep search and filters visible for Student ID, student name, event, date,
  and status.
- Show student information, event details, volunteer hours, remarks, and the
  complete private photo gallery on the submission page.
- Keep the evaluation panel visible while reviewing the submission.
- Separate **Approve**, **Request Revision**, and **Reject** actions clearly.
- Require remarks for rejection and revision requests.
- Show a confirmation state after evaluation with a **Next Pending
  Submission** action.
- Provide an evaluation history view without exposing account-management
  controls.

### Admin workflow

Primary flow:

```text
Dashboard → Users or Records → Search and Filter → Details → Manage
```

- Prioritize system totals and pending work on the dashboard.
- Provide quick access to user management, volunteerism records, and
  evaluation records.
- Make user search, role filters, active/inactive filters, and account actions
  available from one management view.
- Keep account details and actions together so administrators do not need to
  navigate through unrelated pages.
- Require confirmation before deactivation or password reset and explain the
  temporary-password behavior.
- Use consistent filters and status labels across user, activity, and
  evaluation lists.

### Visual direction

Use a restrained “campus field journal” visual language:

- Paper-like neutral surfaces.
- Civic green and dark ink as the primary palette.
- Distinct, accessible colors for pending, approved, rejected, and revision
  requested statuses.
- Clear typography and compact information hierarchy.
- Minimal decoration so task status and next actions remain prominent.

### Self-hosted icons and fonts

- Store only the Lucide SVG icons used by the application in
  `frontend/src/assets/icons/`.
- Render icons as inline SVGs so their strokes inherit `currentColor`.
- Use accessible labels for icon-only controls and `aria-hidden="true"` for
  decorative icons.
- Do not load icons from a CDN, use icon fonts, or add a runtime icon library.
- Include the Lucide license/attribution file with the local assets.
- Store local WOFF2 font files in `frontend/src/assets/fonts/`.
- Use `@font-face` with `font-display: swap` and load only required weights.
- Use Source Serif 4 for journal-style headings and Source Sans 3 for
  interface text and data.
- Do not request fonts from external hosts.

## 11. Dashboard Requirements

### Student dashboard

Show:

- Student information
- Total activities
- Total submitted hours
- Total approved hours
- Pending, approved, rejected, and revision-requested counts
- Activity list with event, date, hours, photo count, submission date, and
  status

### Evaluator dashboard

Show:

- Total submissions
- Pending evaluations
- Approved submissions
- Rejected submissions
- Revision requests

Support filtering by Student ID, student name, event name, activity date, and
status.

### Admin dashboard

Show:

- Total students
- Total evaluators
- Total submissions
- Pending evaluations
- Approved submissions
- Rejected submissions
- Total approved volunteer hours

## 12. Validation and Security

- Validate all request bodies on the server.
- Require positive volunteer hours.
- Validate activity dates.
- Trim and length-limit text fields.
- Reject duplicate Student IDs.
- Use only prepared statements created by `backend/db/queries.js`.
- Never trust client-side image compression or MIME declarations.
- Never retain an uncompressed original after the upload request completes.
- Use HTTP-only, `SameSite=Lax` session cookies.
- Verify the request `Origin` on state-changing requests.
- Add basic security headers in local middleware.
- Restrict font and icon assets to same-origin files; do not load external
  font or icon resources.
- Do not expose upload paths or database files publicly.
- Return generic login and recovery errors to prevent account enumeration.
- Invalidate sessions after password changes and account deactivation.
- Use transactions when creating activities with photos and when recording
  evaluations.
- Preserve all evaluation history.
- Respect keyboard navigation, visible focus, labels, contrast, and reduced
  motion.

## 13. Test Plan

### Unit tests

- Password hashing and verification.
- Recovery-code generation, expiry, and one-time use.
- Volunteer-hour and date validation.
- Photo type, signature, and size validation.
- Server-side photo compression, resizing, and temporary-file cleanup.
- Evaluation status transition rules.

### Integration tests

- Registration rejects duplicate Student IDs.
- Login rejects invalid and inactive accounts.
- Students cannot access another student's activity or photo.
- Stored photos are compressed WebP files and original uploads are removed.
- Evaluators cannot access admin account management.
- Admins can manage users and records.
- Students can edit pending and revision-requested activities only.
- Evaluations create immutable history rows.
- Password reset forces the required password change.

### End-to-end smoke test

1. Register a student and save the recovery code.
2. Log in and submit an activity with multiple photos.
3. Log in as an evaluator and approve or request revision.
4. Confirm the student sees the new status and remarks.
5. Log in as an admin and reset the student's password.
6. Confirm the student is forced to change the temporary password.

## 14. Implementation Order

1. Create the Vite frontend and Express backend skeleton.
2. Add the custom migration runner, migration tracking table, and initial
   database migration.
3. Add the SQLite connection and centralized `backend/db/queries.js` query
   factory.
4. Implement authentication, sessions, recovery codes, and forced password
   changes.
5. Add role and ownership middleware.
6. Implement student activity, server-side photo compression, and secure photo
   upload flows.
7. Implement evaluator review and evaluation history.
8. Implement admin dashboard and account management.
9. Add self-hosted Lucide SVG icons, local fonts, and the shared visual system.
10. Build responsive role-specific pages and navigation.
11. Add validation, security headers, audit logging, and error handling.
12. Add automated tests and run the full smoke workflow.

## 15. Out of Scope

- Email or SMS delivery of recovery codes.
- Multi-server deployment.
- Cloud object storage.
- Social login.
- Notifications beyond in-app status and feedback.
- A fixed upper limit on the number of activities per student.
