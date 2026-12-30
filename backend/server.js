import express from 'express';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { assertMigrationsCurrent } from './migrate.js';
import { openDatabase } from './db/connection.js';
import { startPhotoWorker } from './photo-worker.js';
import { registerRoutes } from './routes/index.js';

const port = Number(process.env.PORT || 3000);
const frontendDirectory = path.resolve('frontend/dist');

const store = openDatabase();
assertMigrationsCurrent(store);

const app = express();

app.disable('x-powered-by');
app.use((request, response, next) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'same-origin');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
      + "img-src 'self' data: blob:; font-src 'self'; connect-src 'self' http://localhost:3000",
  );
  next();
});

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

app.use((request, response, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) {
    next();
    return;
  }
  const origin = request.headers.origin;
  if (!origin || origin === 'http://localhost:3000' || origin === 'http://localhost:5173') {
    next();
    return;
  }
  response.status(403).json({ error: 'Origin is not allowed' });
});

registerRoutes(app, store);
startPhotoWorker(store);

if (existsSync(frontendDirectory)) {
  app.use(express.static(frontendDirectory, { index: 'index.html' }));
  app.get(/^(?!\/api).*/, (_request, response) => {
    response.sendFile(path.join(frontendDirectory, 'index.html'));
  });
}

app.use((error, _request, response, _next) => {
  console.error(error);
  if (response.headersSent) return;
  const message = String(error.message || '');
  const badRequest = error.name === 'MulterError'
    || message.match(/required|invalid|must be|only|too long|positive|not found|already exists|locked|permission|cannot be|recovery details/i);
  let status = 500;
  let errorMessage = 'The server could not complete that request';
  if (badRequest) {
    status = 400;
    errorMessage = message;
  }
  response.status(status).json({ error: errorMessage });
});

app.listen(port, () => {
  console.log(`Volunteerism server listening on http://localhost:${port}`);
});
