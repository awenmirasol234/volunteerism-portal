import { createAdminRouter } from './admin.js';
import { createAuthRouter } from './auth.js';
import { createActivitiesRouter } from './activities.js';
import { createEvaluatorRouter } from './evaluator.js';

export function registerRoutes(app, store) {
  app.get('/api/health', (_request, response) => response.json({ ok: true }));
  app.use('/api', createAuthRouter(store));
  app.use('/api', createActivitiesRouter(store));
  app.use('/api', createEvaluatorRouter(store));
  app.use('/api', createAdminRouter(store));
}
