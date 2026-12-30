const MAX_TEXT = 500;

export function cleanText(value, name, { required = false, max = MAX_TEXT } = {}) {
  const text = String(value ?? '').trim();
  if (required && !text) throw new Error(`${name} is required`);
  if (text.length > max) throw new Error(`${name} is too long`);
  return text;
}

export function cleanPassword(value) {
  const password = String(value ?? '');
  if (password.length < 8) throw new Error('Password must be at least 8 characters');
  if (password.length > 200) throw new Error('Password is too long');
  return password;
}

export function cleanStudentId(value) {
  const studentId = cleanText(value, 'Student ID', { required: true, max: 80 });
  if (!/^[A-Za-z0-9._-]+$/.test(studentId)) {
    throw new Error('Student ID may contain letters, numbers, dots, underscores, and hyphens only');
  }
  return studentId;
}

export function cleanLoginName(value) {
  const loginName = cleanText(value, 'Login name', { required: true, max: 80 });
  if (!/^[A-Za-z0-9._-]+$/.test(loginName)) {
    throw new Error('Login name may contain letters, numbers, dots, underscores, and hyphens only');
  }
  return loginName;
}

export function cleanActivityFields(body) {
  const activityDate = cleanText(body.activityDate, 'Activity date', { required: true, max: 10 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(activityDate)) throw new Error('Activity date is invalid');
  const date = new Date(`${activityDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== activityDate) {
    throw new Error('Activity date is invalid');
  }
  const eventName = cleanText(body.eventName, 'Event name', { required: true, max: 160 });
  const volunteerHours = Number(body.volunteerHours);
  if (!Number.isFinite(volunteerHours) || volunteerHours <= 0 || volunteerHours > 1000) {
    throw new Error('Volunteer hours must be a positive number');
  }
  return {
    activityDate,
    eventName,
    volunteerHours: Math.round(volunteerHours * 100) / 100,
    description: cleanText(body.description, 'Description', { max: 2000 }),
    notes: cleanText(body.notes, 'Notes', { max: 2000 }),
  };
}

export function cleanEvaluation(body) {
  const status = cleanText(body.status, 'Evaluation status', { required: true, max: 30 });
  if (!['APPROVED', 'REJECTED', 'REVISION_REQUESTED'].includes(status)) {
    throw new Error('Evaluation status is invalid');
  }
  const remarks = cleanText(body.remarks, 'Remarks', {
    required: status !== 'APPROVED',
    max: 2000,
  });
  return { status, remarks };
}
