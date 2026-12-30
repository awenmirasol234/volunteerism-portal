import './styles/main.css';
import { api, upload } from './api.js';
import { currentUser, loadUser, logout, setUser } from './auth.js';
import { icon } from './components/icon.js';

const app = document.querySelector('#app');
const STATUS_LABELS = {
  PENDING: 'Waiting for review',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  REVISION_REQUESTED: 'Changes requested',
};
const DELETABLE_ACTIVITY_STATUSES = ['PENDING', 'REVISION_REQUESTED', 'REJECTED'];
const EDITABLE_ACTIVITY_STATUSES = ['PENDING', 'REVISION_REQUESTED'];
const MAX_PHOTOS = 10;
let pendingCount = 0;
let notificationStream = null;
const currentModuleSrc = document.querySelector('script[type="module"]')?.getAttribute('src') || '';
let lastUpdateCheck = 0;
let updateBannerShown = false;

const esc = (value) => String(value ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#039;');

function formatDate(value) {
  if (!value) return '—';
  let dateValue = value;
  if (value.length === 10) dateValue += 'T00:00:00';
  return new Date(dateValue).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

function formatDateTime(value) {
  if (!value) return '—';
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const hours = (value) => Number(value || 0).toLocaleString(undefined, {
  maximumFractionDigits: 2,
});

const statusBadge = (status) => `<span class="status ${String(status).toLowerCase()}">${esc(STATUS_LABELS[status] || status)}</span>`;

function photoStatusBadge(activity) {
  if (activity.photo_status === 'PROCESSING') return '<span class="photo-status processing">Photos processing…</span>';
  if (activity.photo_status === 'FAILED') return '<span class="photo-status failed">Photo processing failed</span>';
  return '';
}

function photoStatusNotice(activity) {
  if (activity.photo_status === 'PROCESSING') {
    return '<div class="notice photo-processing"><strong>Photos are processing in the background.</strong><p>This page will update when they are ready.</p></div>';
  }
  if (activity.photo_status === 'FAILED') {
    return `<div class="notice error"><strong>Photo processing failed.</strong><p>${esc(activity.photo_error || 'Edit the activity and try again.')}</p></div>`;
  }
  return '';
}

const errorMessage = (error) => String(error?.message || 'Something went wrong');
const errorText = (error) => esc(errorMessage(error));
const plural = (count, singular, pluralWord = `${singular}s`) => `${count} ${count === 1 ? singular : pluralWord}`;

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function navigate(path) {
  let target = path;
  if (!path.startsWith('#')) target = `#${path}`;
  if (window.location.hash === target) {
    renderRoute().catch((error) => {
      app.innerHTML = `<div class="auth-card-wrap"><div class="auth-card"><h2>Something went wrong</h2><p class="lead">${errorText(error)}</p><a class="button button-primary" href="#/dashboard">Try again</a></div></div>`;
    });
    return;
  }
  window.location.hash = target;
}

function route() {
  const value = window.location.hash.replace(/^#/, '') || '/dashboard';
  if (value.startsWith('/')) return value;
  return `/${value}`;
}

function activeClass(active, href) {
  if (active === href) return 'active';
  return '';
}

function pageSubtitle(subtitle) {
  if (!subtitle) return '';
  return `<p class="page-subtitle">${esc(subtitle)}</p>`;
}

function attentionNotice(stats) {
  if (!stats.revisions) return '';
  return '<div class="notice"><strong>Some activities need changes.</strong><p>Open the activity marked “Changes requested” to see what to update.</p></div>';
}

function authLayout(title, lead, content) {
  return `
    <div class="auth-page">
      <section class="auth-intro">
        <div class="brand-mark">
          <span class="mark">${icon('clipboard')}</span>
          <span>Volunteerism Portal</span>
        </div>
        <h1>Track your volunteer hours.</h1>
        <p>Submit your activities, upload photos, and check your approval status in one place.</p>
      </section>
      <section class="auth-card-wrap">
        <div class="auth-card">
          <h2>${esc(title)}</h2>
          <p class="lead">${esc(lead)}</p>
          ${content}
        </div>
      </section>
    </div>
  `;
}

function field(name, label, type = 'text', value = '', options = '') {
  return `<div class="field">
    <label for="${name}">${esc(label)}</label>
    <input id="${name}" name="${name}" type="${type}" value="${esc(value)}" ${options}>
  </div>`;
}

function navFor(user) {
  if (user.role === 'STUDENT') {
    return [
      ['/dashboard', 'dashboard', 'Dashboard'],
      ['/activities', 'clipboard', 'My activities'],
      ['/profile', 'users', 'My profile'],
    ];
  }
  if (user.role === 'EVALUATOR') {
    return [
      ['/dashboard', 'dashboard', 'Dashboard'],
      ['/submissions', 'clipboard', 'Submissions'],
      ['/students', 'users', 'Students'],
      ['/history', 'clock', 'Evaluation history'],
      ['/profile', 'users', 'My profile'],
    ];
  }
  return [
    ['/dashboard', 'dashboard', 'Dashboard'],
    ['/users', 'users', 'User management'],
    ['/records', 'clipboard', 'Volunteerism records'],
    ['/evaluations', 'check', 'Evaluation records'],
    ['/audit', 'shield', 'Audit log'],
    ['/profile', 'users', 'My profile'],
  ];
}

function shell(content, active = '/dashboard') {
  const user = currentUser();
  const initial = (user?.fullName || '?').charAt(0).toUpperCase();
  return `
    <div class="shell">
      <aside class="sidebar" id="sidebar">
        <div class="sidebar-head">
          <div class="brand-mark">
            <span class="mark">${icon('clipboard')}</span>
            <span>Volunteerism Portal</span>
          </div>
          <button class="sidebar-close mobile-only" id="close-menu-button" type="button" aria-label="Close navigation">${icon('close')}</button>
        </div>
        <div>
          <div class="nav-label">${esc(user.role.toLowerCase())} workspace</div>
          <nav class="nav">
            ${navFor(user).map(([href, iconName, label]) => `
              <a class="nav-link ${activeClass(active, href)}" href="#${href}">
                ${icon(iconName)} <span>${esc(label)}</span>${user.role === 'EVALUATOR' && href === '/submissions' ? `<span class="nav-badge" id="pending-badge">${pendingCount > 0 ? pendingCount : ''}</span>` : ''}
              </a>`).join('')}
          </nav>
        </div>
        <div class="sidebar-footer">
          <div class="user-chip">
            <span class="avatar">${esc(initial)}</span>
            <div><strong>${esc(user.fullName)}</strong><small>${esc(user.studentId || user.loginName)}</small></div>
          </div>
          <button class="button logout-button" id="logout-button">${icon('logout')} Sign out</button>
        </div>
      </aside>
      <div class="sidebar-backdrop" id="sidebar-backdrop"></div>
      <main class="main">
        <div class="mobile-bar">
          <span class="menu-button-wrap"><button id="menu-button" aria-label="Open navigation">${icon('menu')}</button>${user.role === 'EVALUATOR' ? `<span class="menu-dot${pendingCount > 0 ? '' : ' hidden'}" id="menu-dot"></span>` : ''}</span>
          <div class="brand-mark"><span class="mark">${icon('clipboard')}</span><span>Volunteerism Portal</span></div>
          <span aria-hidden="true"></span>
        </div>
        <div class="page-content">${content}</div>
      </main>
    </div>
  `;
}

async function renderLogin() {
  app.innerHTML = authLayout(
    'Welcome back',
    'Sign in to your account.',
    `<form class="auth-form" id="login-form">
      ${field('identifier', 'Student ID or login name', 'text', '', 'autocomplete="username"')}
      ${field('password', 'Password', 'password', '', 'autocomplete="current-password"')}
      <p class="form-error" id="form-message"></p>
      <button class="button button-primary" type="submit">Sign in</button>
      <div class="auth-links"><a href="#/register">Create a student account</a><a href="#/recover">Use recovery code</a></div>
    </form>`,
  );
  document.querySelector('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const message = document.querySelector('#form-message');
    message.textContent = '';
    try {
      const form = new FormData(event.currentTarget);
      const result = await api('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier: form.get('identifier'), password: form.get('password') }),
      });
      setUser(result.user);
      navigate('/dashboard');
    } catch (error) {
      message.textContent = errorMessage(error);
    }
  });
}

async function renderRegister() {
  app.innerHTML = authLayout(
    'Create an account',
    'Your recovery code is shown once, so save it somewhere safe.',
    `<form class="auth-form" id="register-form">
      ${field('studentId', 'Student ID', 'text', '', 'autocomplete="username"')}
      ${field('fullName', 'Full name', 'text', '', 'autocomplete="name"')}
      ${field('password', 'Password', 'password', '', 'autocomplete="new-password"')}
      <p class="help">Use at least 8 characters.</p>
      <p class="form-error" id="form-message"></p>
      <button class="button button-primary" type="submit">Create account</button>
      <div class="auth-links"><a href="#/login">Back to sign in</a><a href="#/recover">I have a recovery code</a></div>
    </form>`,
  );
  document.querySelector('#register-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const message = document.querySelector('#form-message');
    message.textContent = '';
    try {
      const form = new FormData(event.currentTarget);
      const result = await api('/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          studentId: form.get('studentId'),
          fullName: form.get('fullName'),
          password: form.get('password'),
        }),
      });
      app.innerHTML = authLayout(
        'Save your recovery code',
        'You will need this code if you forget your password.',
        `<div class="notice success"><strong>${esc(result.recoveryCode)}</strong><p>Write it down or store it securely. It expires in 24 hours.</p></div>
        <p class="help">Your account is ready. Sign in to submit your first activity.</p>
        <a class="button button-primary" href="#/login">Continue to sign in</a>`,
      );
    } catch (error) {
      message.textContent = errorMessage(error);
    }
  });
}

async function renderRecover() {
  app.innerHTML = authLayout(
    'Recover access',
    'Use the one-time recovery code from registration.',
    `<form class="auth-form" id="recover-form">
      ${field('identifier', 'Student ID or login name')}
      ${field('recoveryCode', 'Recovery code', 'text', '', 'inputmode="numeric" maxlength="6" pattern="\\d{6}" placeholder="6-digit code" required')}
      ${field('password', 'New password', 'password', '', 'autocomplete="new-password"')}
      <p class="form-error" id="form-message"></p>
      <button class="button button-primary" type="submit">Change password</button>
      <div class="auth-links"><a href="#/login">Back to sign in</a><a href="#/register">Create an account</a></div>
    </form>`,
  );
  document.querySelector('#recover-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const message = document.querySelector('#form-message');
    message.textContent = '';
    try {
      const form = new FormData(event.currentTarget);
      await api('/auth/recover', {
        method: 'POST',
        body: JSON.stringify({
          identifier: form.get('identifier'),
          recoveryCode: form.get('recoveryCode'),
          password: form.get('password'),
        }),
      });
      navigate('/login');
    } catch (error) {
      message.textContent = errorMessage(error);
    }
  });
}

async function renderChangePassword() {
  app.innerHTML = authLayout(
    'Choose a new password',
    'Your account has a temporary password. Set a private password to continue.',
    `<form class="auth-form" id="change-password-form">
      ${field('password', 'New password', 'password', '', 'autocomplete="new-password"')}
      <p class="help">Use at least 8 characters.</p>
      <p class="form-error" id="form-message"></p>
      <button class="button button-primary" type="submit">Save new password</button>
    </form>`,
  );
  document.querySelector('#change-password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const message = document.querySelector('#form-message');
    message.textContent = '';
    try {
      const form = new FormData(event.currentTarget);
      const result = await api('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ password: form.get('password') }),
      });
      setUser(result.user);
      navigate('/dashboard');
    } catch (error) {
      message.textContent = errorMessage(error);
    }
  });
}

function updatePendingBadge(count) {
  pendingCount = Number(count || 0);
  const badge = document.querySelector('#pending-badge');
  if (badge) badge.textContent = pendingCount > 0 ? String(pendingCount) : '';
  const dot = document.querySelector('#menu-dot');
  if (dot) dot.classList.toggle('hidden', pendingCount <= 0);
}

function syncEvaluatorNotifications(user) {
  if (!user || user.role !== 'EVALUATOR') {
    notificationStream?.close();
    notificationStream = null;
    pendingCount = 0;
    return;
  }
  if (notificationStream) return;
  notificationStream = new EventSource('/api/evaluator/notifications');
  notificationStream.onmessage = (event) => {
    try {
      const nextCount = Number(JSON.parse(event.data)?.count || 0);
      const increased = nextCount > pendingCount;
      updatePendingBadge(nextCount);
      if (increased && (route() === '/dashboard' || route() === '/submissions')) {
        renderRoute().catch(() => {});
      }
    } catch {
      // Ignore malformed notification events.
    }
  };
}

function attachShell() {
  document.querySelector('#logout-button')?.addEventListener('click', async () => {
    syncEvaluatorNotifications(null);
    await logout();
    navigate('/login');
  });
  const setMenuOpen = (open) => {
    document.querySelector('#sidebar')?.classList.toggle('open', open);
    document.querySelector('#sidebar-backdrop')?.classList.toggle('open', open);
  };
  document.querySelector('#menu-button')?.addEventListener('click', () => {
    const isOpen = document.querySelector('#sidebar')?.classList.contains('open');
    setMenuOpen(!isOpen);
  });
  document.querySelector('#close-menu-button')?.addEventListener('click', () => setMenuOpen(false));
  document.querySelector('#sidebar-backdrop')?.addEventListener('click', () => setMenuOpen(false));
  document.querySelectorAll('.sidebar a').forEach((link) => {
    link.addEventListener('click', () => setMenuOpen(false));
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && document.querySelector('#sidebar')?.classList.contains('open')) {
      setMenuOpen(false);
    }
  }, { once: false });
}

function renderShell(content, active) {
  app.innerHTML = shell(content, active);
  attachShell();
  syncEvaluatorNotifications(currentUser());
}

function pageHeader(eyebrow, title, subtitle, action = '') {
  return `<div class="page-header"><div><p class="eyebrow">${esc(eyebrow)}</p><h1>${esc(title)}</h1>${pageSubtitle(subtitle)}</div>${action}</div>`;
}

function statCard(label, value, tone = '') {
  return `<article class="stat-card ${tone}"><div class="stat-label">${esc(label)}</div><div class="stat-value">${esc(value)}</div></article>`;
}

function activityAction(activity, action) {
  if (!action) return '';
  return `<a class="button button-quiet button-small" href="#/activities/${activity.id}">View ${icon('chevron')}</a>`;
}

function evaluationRemark(evaluation) {
  if (!evaluation.remarks) return '';
  return `<p>${esc(evaluation.remarks)}</p>`;
}

function activityRows(activities, action = true, selectable = false) {
  if (!activities?.length) {
    return `<div class="empty">${icon('clipboard')}<div>No activities yet. Start your first record.</div></div>`;
  }
  return `<div class="activity-list">${activities.map((activity) => `
    <article class="activity-card">
      ${selectable ? `<label class="activity-select"><input class="activity-checkbox" type="checkbox" value="${activity.id}" aria-label="Select ${esc(activity.event_name)}" ${DELETABLE_ACTIVITY_STATUSES.includes(activity.status) ? '' : 'disabled'}></label>` : ''}
      <div class="activity-card-main">
        <h3>${esc(activity.event_name)}</h3>
        <div class="activity-meta">
          <span>${icon('calendar')}${esc(formatDate(activity.activity_date))}</span>
          <span>${icon('clock')}${esc(hours(activity.volunteer_hours))} hours</span>
          <span>${icon('image')}${esc(plural(activity.photo_count || 0, 'photo'))}</span>
        </div>
      </div>
      <div class="activity-card-actions">
        ${statusBadge(activity.status)}
        ${photoStatusBadge(activity)}
        ${activityAction(activity, action)}
      </div>
    </article>`).join('')}</div>`;
}

function pollWhileProcessing(items, targetRoute, render) {
  if (!items?.some((item) => item?.photo_status === 'PROCESSING')) return;
  setTimeout(() => {
    if (route() === targetRoute) render().catch(() => {});
  }, 1500);
}

async function renderStudentDashboard() {
  const data = await api('/student/dashboard');
  const stats = data.stats || {};
  renderShell(`
    ${pageHeader('Student workspace', `Good to see you, ${data.user.fullName.split(' ')[0]}.`, 'Track your volunteer hours and check if your activities are approved.', '<a class="button button-primary" href="#/activities/new">'+icon('plus')+' Add activity</a>')}
    <div class="stats-grid stats-grid-3">
      ${statCard('Approved hours', hours(stats.approved_hours), 'green')}
      ${statCard('Waiting for review', stats.pending || 0, 'accent')}
      ${statCard('Needs changes', stats.revisions || 0, 'red')}
    </div>
    ${attentionNotice(stats)}
    <section class="panel">
      <div class="panel-heading"><div><h2>Recent activities</h2><p>Your latest submitted activities.</p></div><a class="link-button" href="#/activities">View all</a></div>
      ${activityRows(data.activities?.slice(0, 5))}
    </section>
  `, '/dashboard');
  pollWhileProcessing(data.activities?.slice(0, 5), '/dashboard', renderStudentDashboard);
}

async function renderStudentActivities(selectMode = false) {
  const data = await api('/activities');
  const activities = data.activities || [];
  const canBulkDelete = activities.some((activity) => DELETABLE_ACTIVITY_STATUSES.includes(activity.status));
  const toggleAction = canBulkDelete
    ? `<button class="button button-quiet button-small" id="toggle-select-mode" type="button">${selectMode ? 'Done' : 'Select to delete'}</button>`
    : '';
  renderShell(`
    ${pageHeader('Student workspace', 'My activities', 'View, edit, or delete your submitted activities.', '<a class="button button-primary" href="#/activities/new">'+icon('plus')+' Add activity</a>')}
    <section class="panel">
      ${activities.length ? `<div class="panel-heading"><div><h2>All activities</h2><p>${esc(plural(activities.length, 'activity', 'activities'))}</p></div>${toggleAction}</div>` : ''}
      ${selectMode && canBulkDelete ? '<div class="bulk-toolbar"><label class="select-all"><input id="select-all-activities" type="checkbox"> Select all</label><button class="button button-danger button-small" id="delete-selected-activities" disabled>Delete selected</button></div>' : ''}
      ${activityRows(activities, true, selectMode)}
    </section>
  `, '/activities');
  pollWhileProcessing(activities, '/activities', () => renderStudentActivities(selectMode));
  document.querySelector('#toggle-select-mode')?.addEventListener('click', () => {
    renderStudentActivities(!selectMode);
  });
  if (!selectMode) return;
  const checkboxes = [...document.querySelectorAll('.activity-checkbox:not(:disabled)')];
  const selectAll = document.querySelector('#select-all-activities');
  const deleteButton = document.querySelector('#delete-selected-activities');
  if (!selectAll || !deleteButton) return;
  const syncSelection = () => {
    const selected = checkboxes.filter((checkbox) => checkbox.checked);
    deleteButton.disabled = !selected.length;
    deleteButton.textContent = selected.length ? `Delete selected (${selected.length})` : 'Delete selected';
    selectAll.checked = checkboxes.length > 0 && selected.length === checkboxes.length;
    selectAll.indeterminate = selected.length > 0 && selected.length < checkboxes.length;
  };
  selectAll.addEventListener('change', () => {
    checkboxes.forEach((checkbox) => { checkbox.checked = selectAll.checked; });
    syncSelection();
  });
  checkboxes.forEach((checkbox) => checkbox.addEventListener('change', syncSelection));
  deleteButton.addEventListener('click', async () => {
    const ids = checkboxes.filter((checkbox) => checkbox.checked).map((checkbox) => Number(checkbox.value));
    if (!ids.length || !window.confirm(`Delete ${ids.length} ${ids.length === 1 ? 'activity' : 'activities'} and their photos?`)) return;
    deleteButton.disabled = true;
    try {
      await api('/activities', { method: 'DELETE', body: JSON.stringify({ ids }) });
      await renderStudentActivities();
    } catch (error) {
      window.alert(error.message);
      syncSelection();
    }
  });
}

function activityFormMarkup(activity) {
  const editing = Boolean(activity);
  let title = 'Add an activity';
  let subtitle = 'Enter your activity details and upload photos.';
  let photoLabel = '(required)';
  let photoRequired = 'required';
  let cancelHref = '#/activities';
  let submitLabel = 'Submit activity';
  if (editing) {
    title = 'Edit activity';
    subtitle = 'Update your activity details or upload new photos.';
    photoLabel = '(optional; selecting new photos replaces the existing set)';
    photoRequired = '';
    cancelHref = `#/activities/${activity.id}`;
    submitLabel = 'Save changes';
  }
  return `
    ${pageHeader('Student workspace', title, subtitle)}
    <form class="panel activity-form" id="activity-form">
      <section class="form-section">
        <div class="form-section-head">
          <h2>Activity details</h2>
          <p>Enter the event name, date, and volunteer hours.</p>
        </div>
        <div class="form-grid">
          <div class="field full"><label for="eventName">Event name</label><input id="eventName" name="eventName" type="text" value="${esc(activity?.event_name || '')}" placeholder="Community clean-up drive" required></div>
          ${field('activityDate', 'Date of activity', 'date', activity?.activity_date || '', 'required')}
          ${field('volunteerHours', 'Volunteer hours', 'number', activity?.volunteer_hours || '', 'min="0.1" step="0.1" placeholder="4.5" required')}
        </div>
      </section>
      <section class="form-section">
        <div class="form-section-head">
          <h2>Supporting photos</h2>
          <p>Attach clear photo evidence for evaluator verification.</p>
        </div>
        <div class="photo-input">
          <div class="photo-dropzone-head">
            ${icon('image')}
            <div>
              <label for="photos">Upload photos ${photoLabel}</label>
              <p class="help">Up to 10 photos (JPG, PNG, or WebP).</p>
            </div>
          </div>
          <input id="photos" name="photos" type="file" accept="image/jpeg,image/png,image/webp" multiple ${photoRequired}>
          <div id="photo-preview" class="photo-preview-grid"></div>
        </div>
      </section>
      <p class="form-error" id="form-message"></p>
      <div class="form-actions"><a class="button button-quiet" href="${cancelHref}">Cancel</a><button class="button button-primary" type="submit">${submitLabel}</button></div>
    </form>
  `;
}

async function renderActivityForm(id = null) {
  let activity = null;
  if (id) activity = (await api(`/activities/${id}`)).activity;
  renderShell(activityFormMarkup(activity), '/activities');
  const form = document.querySelector('#activity-form');
  const input = document.querySelector('#photos');
  const preview = document.querySelector('#photo-preview');
  const message = document.querySelector('#form-message');
  const submitButton = form.querySelector('button[type="submit"]');
  const submitLabel = submitButton.textContent;
  if (activity?.photos?.length) {
    preview.innerHTML = `<p class="help full">Current photos</p>${activity.photos.map((photo) => `<figure class="photo-thumb"><img loading="lazy" decoding="async" src="${photo.url}" alt="${esc(photo.originalName)}"><figcaption>${esc(photo.originalName)}</figcaption></figure>`).join('')}`;
  }
  input.addEventListener('change', () => {
    const files = [...input.files];
    if (files.length > MAX_PHOTOS) {
      input.value = '';
      preview.innerHTML = '';
      message.className = 'form-error';
      message.textContent = `You can upload at most ${MAX_PHOTOS} photos per activity.`;
      return;
    }
    message.textContent = '';
    preview.innerHTML = files.length
      ? `<p class="help full">${esc(plural(files.length, 'photo'))} selected</p><ul class="photo-file-list">${files.map((file) => `<li><span>${esc(file.name)}</span><small>${esc(formatBytes(file.size))}</small></li>`).join('')}</ul>`
      : '';
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    message.textContent = '';
    if (input.files.length > MAX_PHOTOS) {
      message.className = 'form-error';
      message.textContent = `You can upload at most ${MAX_PHOTOS} photos per activity.`;
      return;
    }
    const formData = new FormData(form);
    if (id && input.files.length) formData.append('replacePhotos', 'true');
    const hasPhotos = input.files.length > 0;
    submitButton.disabled = true;
    submitButton.textContent = hasPhotos ? 'Uploading…' : 'Saving…';
    message.className = 'form-error upload-status';
    message.textContent = hasPhotos ? 'Uploading photos…' : 'Saving…';
    try {
      let endpoint = '/activities';
      let method = 'POST';
      if (id) {
        endpoint = `/activities/${id}`;
        method = 'PATCH';
      }
      const result = await upload(endpoint, formData, {
        method,
        onProgress: (percent) => {
          if (percent >= 100) {
            submitButton.textContent = 'Processing photos…';
            message.textContent = 'Processing photos…';
            return;
          }
          submitButton.textContent = `Uploading… ${percent}%`;
          message.textContent = `Uploading photos… ${percent}%`;
        },
      });
      navigate(`/activities/${result.activity.id}`);
    } catch (error) {
      submitButton.disabled = false;
      submitButton.textContent = submitLabel;
      message.className = 'form-error';
      message.textContent = errorMessage(error);
    }
  });
}

function detailsMarkup(activity, canEdit = false, review = false, asideExtra = '', canDelete = canEdit) {
  let workspace = 'Student workspace';
  let backHref = '#/activities';
  if (review) {
    workspace = 'Evaluator workspace';
    backHref = '#/submissions';
  } else if (currentUser()?.role === 'ADMIN') {
    backHref = '#/records';
  }
  let editAction = '';
  if (canEdit) editAction = `<a class="button button-secondary" href="#/activities/${activity.id}/edit">Edit activity</a>`;
  const headerActions = `<div class="page-actions"><a class="button button-quiet" href="${backHref}">Back</a>${editAction}</div>`;
  let notesMarkup = '';
  if (activity.notes) {
    notesMarkup = `<h3 class="section-label">Notes</h3><p class="body-copy">${esc(activity.notes)}</p>`;
  }
  let photosMarkup = '<div class="empty">No photos attached.</div>';
  if (activity.photos?.length) {
    photosMarkup = `<div class="photo-gallery">${activity.photos.map((photo, index) => `<figure class="photo-thumb"><button type="button" class="photo-thumb-button" data-photo-index="${index}"><img loading="lazy" src="${photo.url}" alt="${esc(photo.originalName)}"><figcaption>${esc(photo.originalName)}</figcaption></button></figure>`).join('')}</div>`;
  }
  let evaluationsMarkup = '<div class="empty">Waiting for an evaluator.</div>';
  if (activity.evaluations?.length) {
    evaluationsMarkup = `<div class="timeline">${activity.evaluations.map((evaluation) => `<div class="timeline-item"><strong>${statusBadge(evaluation.status)}</strong><small>${esc(evaluation.evaluator_name)} · ${esc(formatDateTime(evaluation.created_at))}</small>${evaluationRemark(evaluation)}</div>`).join('')}</div>`;
  }
  let deleteMarkup = '';
  if (canDelete) {
    deleteMarkup = '<section class="panel"><button class="button button-danger" id="delete-activity">Delete activity</button><p class="help">Approved activities cannot be deleted.</p></section>';
  }
  return `
    ${pageHeader(workspace, activity.event_name, `${activity.student_name || 'Your activity'} · Submitted ${formatDateTime(activity.submitted_at)}`, headerActions)}
    <div class="detail-grid">
      <div>
        <section class="panel">
          <div class="panel-heading"><h2>Activity details</h2>${statusBadge(activity.status)}</div>
          <dl class="meta-list">
            <div><dt>Student</dt><dd>${esc(activity.student_name || '—')}</dd></div>
            <div><dt>Student ID</dt><dd>${esc(activity.student_number || '—')}</dd></div>
            <div><dt>Activity date</dt><dd>${esc(formatDate(activity.activity_date))}</dd></div>
            <div><dt>Volunteer hours</dt><dd>${esc(hours(activity.volunteer_hours))}</dd></div>
          </dl>
          ${notesMarkup}
        </section>
        ${photoStatusNotice(activity)}
        <section class="panel">
          <div class="panel-heading"><div><h2>Supporting photos</h2><p>${esc(plural(activity.photos?.length || 0, 'photo'))}</p></div></div>
          ${photosMarkup}
        </section>
      </div>
      <aside>
        ${asideExtra}
        <section class="panel">
          <div class="panel-heading"><div><h2>Evaluation history</h2><p>Feedback stays with the record.</p></div></div>
          ${evaluationsMarkup}
        </section>
        ${deleteMarkup}
      </aside>
    </div>
  `;
}

function attachPhotoLightbox(photos) {
  if (!photos?.length) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'photo-lightbox';
  dialog.innerHTML = `
    <div class="photo-lightbox-head">
      <div class="photo-lightbox-meta"><strong id="lightbox-name"></strong><small id="lightbox-meta"></small></div>
      <button type="button" class="button button-quiet button-small" id="lightbox-close" aria-label="Close photo viewer">${icon('close')}</button>
    </div>
    <div class="photo-lightbox-stage"><img id="lightbox-img" alt=""></div>
    <div class="photo-lightbox-foot">
      <button type="button" class="button button-quiet button-small" id="lightbox-prev">Previous</button>
      <span id="lightbox-count"></span>
      <button type="button" class="button button-quiet button-small" id="lightbox-next">Next</button>
    </div>
  `;
  document.querySelector('.page-content')?.appendChild(dialog);
  let index = 0;
  const show = (nextIndex) => {
    index = (nextIndex + photos.length) % photos.length;
    const photo = photos[index];
    const image = dialog.querySelector('#lightbox-img');
    image.src = photo.url;
    image.alt = photo.originalName;
    dialog.querySelector('#lightbox-name').textContent = photo.originalName;
    dialog.querySelector('#lightbox-meta').textContent = formatBytes(photo.fileSize);
    dialog.querySelector('#lightbox-count').textContent = `${index + 1} / ${photos.length}`;
    dialog.querySelector('#lightbox-prev').disabled = photos.length < 2;
    dialog.querySelector('#lightbox-next').disabled = photos.length < 2;
  };
  document.querySelectorAll('[data-photo-index]').forEach((button) => {
    button.addEventListener('click', () => {
      show(Number(button.dataset.photoIndex));
      dialog.showModal();
    });
  });
  dialog.querySelector('#lightbox-close').addEventListener('click', () => dialog.close());
  dialog.querySelector('#lightbox-prev').addEventListener('click', () => show(index - 1));
  dialog.querySelector('#lightbox-next').addEventListener('click', () => show(index + 1));
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') show(index - 1);
    if (event.key === 'ArrowRight') show(index + 1);
  });
}

async function renderActivityDetail(id) {
  const activity = (await api(`/activities/${id}`)).activity;
  const user = currentUser();
  const isStudent = user.role === 'STUDENT';
  renderShell(
    detailsMarkup(
      activity,
      isStudent && EDITABLE_ACTIVITY_STATUSES.includes(activity.status),
      false,
      '',
      isStudent && DELETABLE_ACTIVITY_STATUSES.includes(activity.status),
    ),
    '/activities',
  );
  attachPhotoLightbox(activity.photos);
  document.querySelector('#delete-activity')?.addEventListener('click', async () => {
    if (!window.confirm('Delete this activity and its photos?')) return;
    try {
      await api(`/activities/${id}`, { method: 'DELETE' });
      navigate('/activities');
    } catch (error) {
      window.alert(error.message);
    }
  });
  pollWhileProcessing([activity], `/activities/${id}`, () => renderActivityDetail(id));
}

function submissionTable(items, reviewPath = '/submissions', actionLabel = 'Review') {
  if (!items?.length) return '<div class="empty">'+icon('clipboard')+'<div>No submissions match these filters.</div></div>';
  return `<div class="table-wrap"><table><thead><tr><th>Student</th><th>Event</th><th>Date</th><th>Hours</th><th>Photos</th><th>Status</th><th></th></tr></thead><tbody>${items.map((item) => `
    <tr><td><strong>${esc(item.student_name)}</strong><br><small>${esc(item.student_number)}</small></td><td>${esc(item.event_name)}</td><td>${esc(formatDate(item.activity_date))}</td><td>${esc(hours(item.volunteer_hours))}</td><td>${esc(item.photo_count)}</td><td>${statusBadge(item.status)}</td><td><a class="button button-quiet button-small" href="#${reviewPath}/${item.id}">${esc(actionLabel)}</a></td></tr>`).join('')}</tbody></table></div>`;
}

async function renderEvaluatorDashboard() {
  const [summary, submissions] = await Promise.all([
    api('/evaluator/dashboard'),
    api('/evaluator/submissions?status=PENDING'),
  ]);
  const stats = summary.stats || {};
  renderShell(`
    ${pageHeader('Evaluator workspace', 'Pending reviews', 'Review submitted activities and approve or request changes.')}
    <div class="stats-grid">
      ${statCard('Pending review', stats.pending || 0, 'accent')}
      ${statCard('Approved', stats.approved || 0, 'green')}
      ${statCard('Rejected', stats.rejected || 0, 'red')}
      ${statCard('Changes requested', stats.revisions || 0, 'blue')}
    </div>
    <section class="panel"><div class="panel-heading"><div><h2>Pending queue</h2><p>The next records that need a decision.</p></div><a class="button button-primary button-small" href="#/submissions">Open queue</a></div>${submissionTable(submissions.submissions)}</section>
  `, '/dashboard');
}

async function renderSubmissions() {
  renderShell(`
    ${pageHeader('Evaluator workspace', 'Submission queue', 'Search activities, check photos, and save your decision.')}
    <section class="panel">
      <form class="filters" id="submission-filters">
        <div class="field"><label for="search">Search</label><input id="search" name="search" placeholder="Student ID, name, or event"></div>
        <div class="field"><label for="date">Activity date</label><input id="date" name="date" type="date"></div>
        <div class="field"><label for="status">Status</label><select id="status" name="status"><option value="">All statuses</option><option value="PENDING">Waiting for review</option><option value="REVISION_REQUESTED">Changes requested</option><option value="APPROVED">Approved</option><option value="REJECTED">Rejected</option></select></div>
        <button class="button button-secondary" type="submit">${icon('search')} Find</button>
      </form>
      <div id="submission-results"></div>
    </section>
  `, '/submissions');
  const form = document.querySelector('#submission-filters');
  const load = async () => {
    const values = new FormData(form);
    const params = new URLSearchParams();
    for (const [key, value] of values) if (value) params.set(key, value);
    const data = await api(`/evaluator/submissions?${params}`);
    document.querySelector('#submission-results').innerHTML = submissionTable(data.submissions);
  };
  form.addEventListener('submit', (event) => { event.preventDefault(); load().catch((error) => { document.querySelector('#submission-results').textContent = error.message; }); });
  await load();
}

function evaluatorPanel(activity) {
  if (['PENDING', 'REVISION_REQUESTED'].includes(activity.status)) {
    return `<section class="panel review-panel"><div class="panel-heading"><div><h2>Make a decision</h2><p>Be specific when asking for changes.</p></div></div><form id="evaluation-form"><div class="field"><label for="evaluationStatus">Result</label><select id="evaluationStatus" name="status"><option value="APPROVED">Approve</option><option value="REVISION_REQUESTED">Request changes</option><option value="REJECTED">Reject</option></select></div><div class="field"><label for="remarks">Remarks</label><textarea id="remarks" name="remarks" placeholder="What should the student know?"></textarea></div><p class="form-error" id="form-message"></p><div class="review-actions"><button class="button button-primary" type="submit">${icon('check')} Save evaluation</button><a class="button button-quiet" href="#/submissions">Back to queue</a></div></form></section>`;
  }
  return '<section class="notice"><strong>This submission is locked.</strong><p>Evaluation history is preserved and cannot be overwritten.</p></section>';
}

async function renderEvaluatorDetail(id) {
  const activity = (await api(`/evaluator/submissions/${id}`)).activity;
  renderShell(detailsMarkup(activity, false, true, evaluatorPanel(activity)), '/submissions');
  attachPhotoLightbox(activity.photos);
  const form = document.querySelector('#evaluation-form');
  if (!form) return;
  const status = document.querySelector('#evaluationStatus');
  const remarks = document.querySelector('#remarks');
  const message = document.querySelector('#form-message');
  const syncRemarks = () => {
    remarks.required = status.value !== 'APPROVED';
    if (status.value === 'APPROVED') {
      remarks.placeholder = 'Optional feedback';
      return;
    }
    remarks.placeholder = 'Required for this result';
  };
  status.addEventListener('change', syncRemarks);
  syncRemarks();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    message.textContent = '';
    try {
      await api(`/evaluator/submissions/${id}/evaluations`, {
        method: 'POST',
        body: JSON.stringify({ status: status.value, remarks: remarks.value }),
      });
      navigate('/submissions');
    } catch (error) {
      message.textContent = errorMessage(error);
    }
  });
}

function studentTable(students) {
  if (!students?.length) return '<div class="empty">No matching students.</div>';
  const rows = students.map((student) => {
    let account = '<span class="status rejected">Inactive</span>';
    if (student.is_active) account = '<span class="status approved">Active</span>';
    return `<tr><td><strong>${esc(student.full_name)}</strong></td><td>${esc(student.student_id)}</td><td>${esc(student.activity_count || 0)}</td><td>${esc(hours(student.submitted_hours))}</td><td><strong>${esc(hours(student.approved_hours))}</strong></td><td>${account}</td></tr>`;
  }).join('');
  return `<div class="table-wrap"><table><thead><tr><th>Student</th><th>Student ID</th><th>Activities</th><th>Submitted hours</th><th>Approved hours</th><th>Account</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function evaluationTable(evaluations, emptyMessage) {
  if (!evaluations?.length) return `<div class="empty">${emptyMessage}</div>`;
  const rows = evaluations.map((item) => `<tr><td>${esc(item.student_name)}</td><td>${esc(item.event_name)}</td><td>${statusBadge(item.status)}</td><td>${esc(item.evaluator_name)}</td><td>${esc(formatDateTime(item.created_at))}</td></tr>`).join('');
  return `<div class="table-wrap"><table><thead><tr><th>Student</th><th>Event</th><th>Result</th><th>Evaluator</th><th>Date</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function renderStudents() {
  renderShell(`
    ${pageHeader('Evaluator workspace', 'Registered students', 'View rendered hours and search by Student ID or name.')}
    <section class="panel">
      <form class="filters" id="student-filters">
        <div class="field"><label for="search">Search</label><input id="search" name="search" placeholder="Student ID or name"></div>
        <button class="button button-secondary" type="submit">${icon('search')} Find</button>
      </form>
      <div id="student-results"></div>
    </section>
  `, '/students');
  const form = document.querySelector('#student-filters');
  const load = async () => {
    const search = String(new FormData(form).get('search') || '').trim();
    const params = search ? `?${new URLSearchParams({ search })}` : '';
    const data = await api(`/evaluator/students${params}`);
    document.querySelector('#student-results').innerHTML = studentTable(data.students);
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    load().catch((error) => { document.querySelector('#student-results').textContent = error.message; });
  });
  await load();
}

async function renderHistory() {
  const data = await api('/evaluator/evaluations');
  renderShell(`
    ${pageHeader('Evaluator workspace', 'Evaluation history', 'Past decisions made by evaluators.')}
    <section class="panel">${evaluationTable(data.evaluations, 'No evaluations yet.')}</section>
  `, '/history');
}

async function renderAdminDashboard() {
  const data = await api('/admin/dashboard');
  const stats = data.stats || {};
  renderShell(`
    ${pageHeader('Admin workspace', 'System overview', 'Summary of users, pending reviews, and approved hours.')}
    <div class="stats-grid">
      ${statCard('Students', data.roleCounts?.find((row) => row.role === 'STUDENT')?.count || 0, 'accent')}
      ${statCard('Evaluators', data.roleCounts?.find((row) => row.role === 'EVALUATOR')?.count || 0, 'blue')}
      ${statCard('Pending reviews', stats.pending || 0, 'red')}
      ${statCard('Approved hours', hours(stats.approved_hours), 'green')}
    </div>
    <section class="panel"><div class="panel-heading"><div><h2>At a glance</h2><p>Use the workspace navigation to manage people and records.</p></div></div><div class="callout">${icon('shield')} Administrator controls are protected by server-side role checks.</div></section>
  `, '/dashboard');
}

function userTable(users, currentUserId) {
  if (!users?.length) return '<div class="empty">No accounts found.</div>';
  const rows = users.map((item) => {
    let access = '<span class="status rejected">Inactive</span>';
    let accountAction = 'Activate';
    if (item.is_active) {
      access = '<span class="status approved">Active</span>';
      accountAction = 'Deactivate';
    }
    const deleteAction = item.id !== currentUserId
      ? `<button class="button button-danger button-small" data-delete="${item.id}" data-name="${esc(item.full_name)}">Delete</button>`
      : '';
    return `<tr><td><strong>${esc(item.full_name)}</strong></td><td>${esc(item.student_id || item.login_name)}</td><td>${esc(item.role)}</td><td>${access}</td><td><div class="table-actions"><button class="button button-quiet button-small" data-reset="${item.id}">Reset password</button><button class="button button-quiet button-small" data-toggle="${item.id}" data-active="${item.is_active}">${accountAction}</button>${deleteAction}</div></td></tr>`;
  }).join('');
  return `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Identifier</th><th>Role</th><th>Access</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function formatAuditDetails(details) {
  if (!details) return '—';
  const text = String(details).trim();
  if (text.startsWith('{')) {
    try {
      const data = JSON.parse(text);
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        if (data.status) {
          const label = STATUS_LABELS[data.status] || data.status;
          return data.remarks ? `${label}: ${data.remarks}` : label;
        }
        return Object.entries(data)
          .filter(([, value]) => value !== '' && value != null)
          .map(([key, value]) => `${key}: ${value}`)
          .join(', ') || '—';
      }
    } catch {
      // Fall back to the raw string if it is not valid JSON.
    }
  }
  return text;
}

function auditTable(logs) {
  if (!logs?.length) return '<div class="empty">No audit events yet.</div>';
  const rows = logs.map((item) => `<tr><td><strong>${esc(item.action)}</strong></td><td>${esc(item.actor_name || 'System')}</td><td>${esc(item.entity_type)} ${esc(item.entity_id || '')}</td><td>${esc(formatAuditDetails(item.details))}</td><td>${esc(formatDateTime(item.created_at))}</td></tr>`).join('');
  return `<div class="table-wrap"><table><thead><tr><th>Action</th><th>Actor</th><th>Entity</th><th>Details</th><th>Date</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function renderUsers() {
  renderShell(`
    ${pageHeader('Admin workspace', 'User management', 'Create staff accounts, search people, and keep access current.')}
    <div id="admin-message"></div>
    <section class="panel">
      <div class="panel-heading"><div><h2>Create staff account</h2><p>A generated temporary password will require a change at first login.</p></div></div>
      <form id="create-user-form" class="form-grid">
        ${field('fullName', 'Full name')}
        ${field('loginName', 'Login name')}
        <div class="field"><label for="role">Role</label><select id="role" name="role"><option value="EVALUATOR">Evaluator</option><option value="ADMIN">Admin</option></select></div>
        <div class="field"><label for="password">Optional temporary password</label><input id="password" name="password" type="password" placeholder="Leave blank to generate"></div>
        <div class="form-actions full"><button class="button button-primary" type="submit">${icon('plus')} Create account</button></div>
      </form>
    </section>
    <section class="panel"><div class="panel-heading"><div><h2>Accounts</h2><p>Search by name, Student ID, or login name.</p></div></div>
      <form class="filters" id="user-filters"><div class="field"><label for="search">Search</label><input id="search" name="search" placeholder="Search accounts"></div><div class="field"><label for="roleFilter">Role</label><select id="roleFilter" name="role"><option value="">All roles</option><option value="STUDENT">Student</option><option value="EVALUATOR">Evaluator</option><option value="ADMIN">Admin</option></select></div><button class="button button-secondary" type="submit">${icon('search')} Find</button></form>
      <div id="user-results"></div>
    </section>
  `, '/users');
  const message = document.querySelector('#admin-message');
  const load = async () => {
    const form = document.querySelector('#user-filters');
    const values = new FormData(form);
    const params = new URLSearchParams();
    for (const [key, value] of values) if (value) params.set(key, value);
    const data = await api(`/admin/users?${params}`);
    document.querySelector('#user-results').innerHTML = userTable(data.users, currentUser()?.id);
    document.querySelectorAll('[data-reset]').forEach((button) => button.addEventListener('click', async () => {
      if (!window.confirm('Reset this password?')) return;
      try {
        const result = await api(`/admin/users/${button.dataset.reset}/reset-password`, { method: 'POST' });
        message.innerHTML = `<div class="notice success"><strong>Temporary password: ${esc(result.temporaryPassword)}</strong><p>Share it securely and require the user to change it.</p></div>`;
        await load();
      } catch (error) { message.innerHTML = `<div class="notice error">${errorText(error)}</div>`; }
    }));
    document.querySelectorAll('[data-toggle]').forEach((button) => button.addEventListener('click', async () => {
      const active = button.dataset.active === '1';
      let action = 'Activate';
      if (active) action = 'Deactivate';
      if (!window.confirm(`${action} this account?`)) return;
      try { await api(`/admin/users/${button.dataset.toggle}`, { method: 'PATCH', body: JSON.stringify({ isActive: !active }) }); await load(); }
      catch (error) { message.innerHTML = `<div class="notice error">${errorText(error)}</div>`; }
    }));
    document.querySelectorAll('[data-delete]').forEach((button) => button.addEventListener('click', async () => {
      if (!window.confirm(`Permanently delete ${button.dataset.name} and all of their activities and photos?`)) return;
      try {
        await api(`/admin/users/${button.dataset.delete}`, { method: 'DELETE' });
        message.innerHTML = `<div class="notice success"><strong>Account deleted.</strong><p>${esc(button.dataset.name)} and their data were removed.</p></div>`;
        await load();
      } catch (error) { message.innerHTML = `<div class="notice error">${errorText(error)}</div>`; }
    }));
  };
  document.querySelector('#user-filters').addEventListener('submit', (event) => { event.preventDefault(); load(); });
  document.querySelector('#create-user-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      const values = new FormData(form);
      const result = await api('/admin/users', { method: 'POST', body: JSON.stringify(Object.fromEntries(values)) });
      message.innerHTML = `<div class="notice success"><strong>Account created.</strong><p>Temporary password: <strong>${esc(result.temporaryPassword)}</strong></p></div>`;
      form.reset();
      await load();
    } catch (error) { message.innerHTML = `<div class="notice error">${errorText(error)}</div>`; }
  });
  await load();
}

async function renderAdminRecords() {
  const data = await api('/admin/activities');
  renderShell(`
    ${pageHeader('Admin workspace', 'Volunteerism records', 'All submitted activities across the system.')}
    <section class="panel"><form class="filters" id="record-filters"><div class="field"><label for="search">Search</label><input id="search" name="search" placeholder="Student or event"></div><div class="field"><label for="status">Status</label><select id="status" name="status"><option value="">All statuses</option><option value="PENDING">Waiting for review</option><option value="APPROVED">Approved</option><option value="REJECTED">Rejected</option><option value="REVISION_REQUESTED">Changes requested</option></select></div><button class="button button-secondary" type="submit">${icon('search')} Find</button></form><div id="record-results">${submissionTable(data.activities, '/activities', 'Open')}</div></section>
  `, '/records');
  document.querySelector('#record-filters').addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const params = new URLSearchParams(Object.fromEntries(values));
    const result = await api(`/admin/activities?${params}`);
    document.querySelector('#record-results').innerHTML = submissionTable(result.activities, '/activities', 'Open');
  });
}

async function renderAdminEvaluations() {
  const data = await api('/admin/evaluations');
  renderShell(`${pageHeader('Admin workspace', 'Evaluation records', 'Review decisions and evaluator remarks.') }<section class="panel">${evaluationTable(data.evaluations, 'No evaluation records.')}</section>`, '/evaluations');
}

async function renderAudit() {
  const data = await api('/admin/audit-logs');
  renderShell(`${pageHeader('Admin workspace', 'Audit log', 'Important account and evaluation actions.') }<section class="panel">${auditTable(data.logs)}</section>`, '/audit');
}

async function renderProfile() {
  const user = currentUser();
  renderShell(`
    ${pageHeader('Account', 'My profile', 'Keep your name and password current.')}
    <div class="profile-grid">
      <section class="panel">
        <div class="panel-heading"><div><h2>Profile details</h2><p>Your display name across records.</p></div></div>
        <form id="profile-form" class="form-grid">
          <div class="field full"><label for="fullName">Full name</label><input id="fullName" name="fullName" type="text" value="${esc(user.fullName)}" required></div>
          <div class="callout full">${icon('shield')} Your role and login identifier are managed by the system.</div>
          <p class="form-error full" id="form-message"></p>
          <div class="form-actions full"><button class="button button-primary" type="submit">Save profile</button></div>
        </form>
      </section>
      <section class="panel">
        <div class="panel-heading"><div><h2>Change password</h2><p>Update your password without a recovery code.</p></div></div>
        <form id="profile-password-form" class="form-grid">
          <div class="field full"><label for="currentPassword">Current password</label><input id="currentPassword" name="currentPassword" type="password" autocomplete="current-password" required></div>
          ${field('newPassword', 'New password', 'password', '', 'autocomplete="new-password" minlength="8" required')}
          ${field('confirmPassword', 'Confirm new password', 'password', '', 'autocomplete="new-password" minlength="8" required')}
          <p class="form-error full" id="password-message"></p>
          <div class="form-actions full"><button class="button button-primary" type="submit">Update password</button></div>
        </form>
      </section>
    </div>
  `, '/profile');
  document.querySelector('#profile-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const message = document.querySelector('#form-message');
    message.className = 'form-error';
    message.textContent = '';
    try {
      const values = new FormData(event.currentTarget);
      const result = await api('/me', { method: 'PATCH', body: JSON.stringify({ fullName: values.get('fullName') }) });
      setUser(result.user);
      message.className = 'form-error success-text';
      message.textContent = 'Profile saved.';
    } catch (error) { message.textContent = errorMessage(error); }
  });
  document.querySelector('#profile-password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const message = document.querySelector('#password-message');
    message.className = 'form-error';
    message.textContent = '';
    const values = new FormData(form);
    const newPassword = String(values.get('newPassword') ?? '');
    if (newPassword !== String(values.get('confirmPassword') ?? '')) {
      message.textContent = 'New passwords do not match';
      return;
    }
    try {
      const result = await api('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: values.get('currentPassword'),
          password: newPassword,
        }),
      });
      setUser(result.user);
      form.reset();
      message.className = 'form-error success-text';
      message.textContent = 'Password updated.';
    } catch (error) { message.textContent = errorMessage(error); }
  });
}

async function renderRoute() {
  const current = currentUser();
  const path = route();
  if (!current) {
    if (path === '/register') return renderRegister();
    if (path === '/recover') return renderRecover();
    return renderLogin();
  }
  if (current.mustChangePassword) return renderChangePassword();
  if (path === '/change-password') {
    navigate('/profile');
    return;
  }
  if (path === '/dashboard' || path === '/') {
    if (current.role === 'STUDENT') return renderStudentDashboard();
    if (current.role === 'EVALUATOR') return renderEvaluatorDashboard();
    return renderAdminDashboard();
  }
  if (path === '/profile') return renderProfile();
  if (current.role === 'STUDENT') {
    if (path === '/activities') return renderStudentActivities();
    if (path === '/activities/new') return renderActivityForm();
    const edit = path.match(/^\/activities\/(\d+)\/edit$/);
    if (edit) return renderActivityForm(Number(edit[1]));
    const detail = path.match(/^\/activities\/(\d+)$/);
    if (detail) return renderActivityDetail(Number(detail[1]));
  }
  if (current.role === 'EVALUATOR') {
    if (path === '/submissions') return renderSubmissions();
    if (path === '/students') return renderStudents();
    if (path === '/history') return renderHistory();
    const detail = path.match(/^\/submissions\/(\d+)$/);
    if (detail) return renderEvaluatorDetail(Number(detail[1]));
  }
  if (current.role === 'ADMIN') {
    if (path === '/users') return renderUsers();
    if (path === '/records') return renderAdminRecords();
    if (path === '/evaluations') return renderAdminEvaluations();
    if (path === '/audit') return renderAudit();
    const detail = path.match(/^\/activities\/(\d+)$/);
    if (detail) return renderActivityDetail(Number(detail[1]));
  }
  navigate('/dashboard');
}

function showUpdateBanner() {
  if (updateBannerShown) return;
  updateBannerShown = true;
  const banner = document.createElement('div');
  banner.className = 'update-banner';
  banner.setAttribute('role', 'status');
  banner.innerHTML = `
    <p>A new update is available. Refresh to load the latest version.</p>
    <div class="update-banner-actions">
      <button type="button" class="button button-primary button-small" id="refresh-app-button">Refresh</button>
      <button type="button" class="button button-quiet button-small" id="dismiss-update-button" aria-label="Dismiss update notice">${icon('close')}</button>
    </div>
  `;
  document.body.appendChild(banner);
  banner.querySelector('#refresh-app-button').addEventListener('click', () => window.location.reload());
  banner.querySelector('#dismiss-update-button').addEventListener('click', () => banner.remove());
}

async function checkForAppUpdate() {
  if (!import.meta.env.PROD || !currentModuleSrc || updateBannerShown) return;
  const nowMs = Date.now();
  if (nowMs - lastUpdateCheck < 60_000) return;
  lastUpdateCheck = nowMs;
  try {
    const response = await fetch(`/index.html?t=${nowMs}`, { cache: 'no-store' });
    if (!response.ok) return;
    const html = await response.text();
    const match = html.match(/<script[^>]*type=["']module["'][^>]*src=["']([^"']+)["']/i);
    if (match?.[1] && match[1] !== currentModuleSrc) showUpdateBanner();
  } catch {
    // Ignore transient network errors during background update checks.
  }
}

async function boot() {
  await loadUser();
  const showRouteError = (error) => {
    if (error?.message === 'Authentication required') {
      setUser(null);
      navigate('/login');
      return;
    }
    app.innerHTML = `<div class="auth-card-wrap"><div class="auth-card"><h2>Something went wrong</h2><p class="lead">${errorText(error)}</p><a class="button button-primary" href="#/dashboard">Try again</a></div></div>`;
  };
  window.addEventListener('hashchange', () => {
    checkForAppUpdate();
    renderRoute().catch(showRouteError);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForAppUpdate();
  });
  if (import.meta.env.PROD) setInterval(checkForAppUpdate, 60_000);
  await renderRoute().catch(showRouteError);
}

boot().catch((error) => {
  app.innerHTML = `<div class="auth-card-wrap"><div class="auth-card"><h2>Unable to start</h2><p class="lead">${errorText(error)}</p></div></div>`;
});
