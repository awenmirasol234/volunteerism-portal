import dashboard from '../assets/icons/layout-dashboard.svg?raw';
import plus from '../assets/icons/plus.svg?raw';
import clipboard from '../assets/icons/clipboard-check.svg?raw';
import users from '../assets/icons/users.svg?raw';
import image from '../assets/icons/image.svg?raw';
import search from '../assets/icons/search.svg?raw';
import filter from '../assets/icons/filter.svg?raw';
import check from '../assets/icons/check.svg?raw';
import close from '../assets/icons/x.svg?raw';
import menu from '../assets/icons/menu.svg?raw';
import logout from '../assets/icons/log-out.svg?raw';
import calendar from '../assets/icons/calendar.svg?raw';
import clock from '../assets/icons/clock.svg?raw';
import shield from '../assets/icons/shield.svg?raw';
import chevron from '../assets/icons/chevron-right.svg?raw';

const icons = {
  dashboard,
  plus,
  clipboard,
  users,
  image,
  search,
  filter,
  check,
  close,
  x: close,
  menu,
  logout,
  calendar,
  clock,
  shield,
  chevron,
};

export function icon(name, label = '') {
  const svg = icons[name] || icons.dashboard;
  let accessible = ' aria-hidden="true"';
  if (label) accessible = ` role="img" aria-label="${label}"`;
  return `<span class="icon"${accessible}>${svg}</span>`;
}
