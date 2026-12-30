import { Router } from 'express';
import { now } from '../auth.js';
import { ROLES } from '../constants.js';
import { addEvaluatorStream, notifyPendingCount, pendingSubmissionsCount } from '../notifications.js';
import { cleanEvaluation, cleanText } from '../validation.js';
import {
  asId,
  audit,
  bundle,
  handle,
  reviewerOnly,
} from './helpers.js';

export function createEvaluatorRouter(store) {
  const router = Router();
  const reviewers = reviewerOnly(store);

  router.get('/evaluator/dashboard', ...reviewers, handle(async (_request, response) => {
    response.json({ stats: store.activities.statsAll() });
  }));

  router.get('/evaluator/notifications', ...reviewers, (request, response) => {
    response.setHeader('Content-Type', 'text/event-stream');
    response.setHeader('Cache-Control', 'no-cache');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders?.();
    response.write(`data: ${JSON.stringify({ count: pendingSubmissionsCount(store) })}\n\n`);
    const remove = addEvaluatorStream(response);
    const keepAlive = setInterval(() => {
      try {
        response.write(': keep-alive\n\n');
      } catch {
        clearInterval(keepAlive);
        remove();
      }
    }, 25_000);
    request.on('close', () => {
      clearInterval(keepAlive);
      remove();
    });
  });

  router.get('/evaluator/students', ...reviewers, handle(async (request, response) => {
    response.json({
      students: store.users.studentsWithHours({
        search: cleanText(request.query.search, 'Search', { max: 120 }),
      }),
    });
  }));

  router.get('/evaluator/submissions', ...reviewers, handle(async (request, response) => {
    response.json({
      submissions: store.activities.forEvaluator({
        search: cleanText(request.query.search, 'Search', { max: 120 }),
        date: cleanText(request.query.date, 'Date', { max: 10 }),
        status: cleanText(request.query.status, 'Status', { max: 30 }),
      }),
    });
  }));

  router.get('/evaluator/submissions/:id', ...reviewers, handle(async (request, response) => {
    const activity = store.activities.byId(asId(request.params.id));
    if (!activity || activity.photo_status !== 'READY') {
      response.status(404).json({ error: 'Submission not found' });
      return;
    }
    response.json({ activity: bundle(store, activity.id) });
  }));

  router.post('/evaluator/submissions/:id/evaluations', ...reviewers,
    handle(async (request, response) => {
      const id = asId(request.params.id);
      const activity = store.activities.byId(id);
      if (!activity) {
        response.status(404).json({ error: 'Submission not found' });
        return;
      }
      if (!['PENDING', 'REVISION_REQUESTED'].includes(activity.status)) {
        throw new Error('This submission is locked after evaluation');
      }
      const evaluation = cleanEvaluation(request.body);
      store.transaction(() => {
        store.evaluations.create(id, request.user.id, evaluation.status, evaluation.remarks, now());
        store.evaluations.updateActivityStatus(id, evaluation.status, now());
        const details = evaluation.remarks
          ? `${evaluation.status}: ${evaluation.remarks}`
          : evaluation.status;
        audit(store, request.user.id, 'ACTIVITY_EVALUATED', 'ACTIVITY', id, details);
      });
      notifyPendingCount(store);
      response.json({ activity: bundle(store, id) });
    }));

  router.get('/evaluator/evaluations', ...reviewers, handle(async (_request, response) => {
    response.json({ evaluations: store.evaluations.recent() });
  }));

  return router;
}
