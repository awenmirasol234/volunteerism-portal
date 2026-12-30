import { api } from './api.js';

let user = null;

export async function loadUser() {
  try {
    user = (await api('/me')).user;
  } catch {
    user = null;
  }
  return user;
}

export function currentUser() {
  return user;
}

export function setUser(value) {
  user = value;
}

export async function logout() {
  await api('/auth/logout', { method: 'POST' });
  user = null;
}
