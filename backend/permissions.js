export function ownsActivity(activity, user) {
  return Boolean(activity && user && activity.student_id === user.id);
}

export function canEditActivity(activity, user) {
  return ownsActivity(activity, user)
    && ['PENDING', 'REVISION_REQUESTED'].includes(activity.status);
}

export function canDeleteActivity(activity, user) {
  return ownsActivity(activity, user) && activity.status !== 'APPROVED';
}

export function canReviewActivity(activity, user) {
  return Boolean(activity && ['ADMIN', 'EVALUATOR'].includes(user?.role));
}
