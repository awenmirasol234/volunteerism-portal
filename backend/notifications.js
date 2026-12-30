const streams = new Set();

export function addEvaluatorStream(response) {
  streams.add(response);
  return () => streams.delete(response);
}

export function pendingSubmissionsCount(store) {
  return Number(store.activities?.statsAll?.()?.pending || 0);
}

export function notifyPendingCount(store, activity = null) {
  const count = pendingSubmissionsCount(store);
  const payload = `data: ${JSON.stringify({ count })}\n\n`;
  for (const response of streams) {
    try {
      response.write(payload);
    } catch {
      streams.delete(response);
    }
  }
  const webhookUrl = process.env.EVALUATOR_WEBHOOK_URL;
  if (activity && webhookUrl) {
    fetch(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event: 'ACTIVITY_SUBMITTED',
        activityId: activity.id,
        eventName: activity.event_name,
        pendingCount: count,
      }),
    }).catch((error) => console.error(`Evaluator webhook failed: ${error.message}`));
  }
  return count;
}
