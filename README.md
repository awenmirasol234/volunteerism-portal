# Student Volunteerism Documentation and Evaluation System

Vanilla Vite frontend, Express API, and SQLite database for documenting and
evaluating student volunteerism activities.

## Requirements

- Node.js 26+
- npm

## Run locally

```bash
npm install
npm run db:migrate
node backend/create-admin.js
npm run dev
```

Open `http://localhost:5173`. The admin creation command prompts for the first
administrator's name, login name, and password. It refuses to create a second
administrator account.

`npm run dev` starts the Express API on port 3000 and Vite on port 5173.

## Run with Docker

```bash
docker compose up -d
docker compose exec -it backend node backend/create-admin.js
```

Open `http://localhost:8200`. To pull prebuilt GHCR images and update running
containers, run `python deploy.py`. SQLite data and compressed photos persist in
the `volunteerism-portal-data` and `volunteerism-portal-photos` Docker volumes.

## Useful commands

```bash
npm run db:migrate
node backend/create-admin.js
npm run build
npm test
npm start
```

Check migration status directly with `node backend/migrate.js --status`.

The server stores SQLite data in `backend/data/` and compressed private photos
in `backend/storage/photos/`. Original upload files are removed after server
compression.

## Account recovery

Student registration displays a one-time recovery code. If it is lost, an
administrator can reset the account. Student resets use the Student ID as a
temporary password and force a password change at the next login.
