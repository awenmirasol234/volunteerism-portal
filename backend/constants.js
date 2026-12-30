export const ROLES = {
  ADMIN: 'ADMIN',
  EVALUATOR: 'EVALUATOR',
  STUDENT: 'STUDENT',
};

export const STATUSES = {
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  REVISION_REQUESTED: 'REVISION_REQUESTED',
};

export const STATUS_LABELS = {
  PENDING: 'Waiting for review',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  REVISION_REQUESTED: 'Changes requested',
};

export const PHOTO_LIMITS = {
  maxFiles: 10,
  maxBytes: 10 * 1024 * 1024,
  maxDimension: 1920,
  quality: 82,
};
