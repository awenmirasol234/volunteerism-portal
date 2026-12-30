import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { assertMigrationsCurrent } from './migrate.js';
import { openDatabase } from './db/connection.js';
import { hashPassword, now } from './auth.js';
import { ROLES } from '../shared/constants.js';
import { cleanLoginName, cleanPassword, cleanText } from './validation.js';

function askLine(question) {
  const readline = createInterface({ input: stdin, output: stdout });
  return readline.question(question).finally(() => readline.close());
}

async function askSecret(question) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    return askLine(question);
  }

  stdout.write(question);
  stdin.setRawMode(true);
  stdin.resume();

  return new Promise((resolve, reject) => {
    let value = '';
    const onKey = (chunk) => {
      const key = chunk.toString();
      if (key === '\u0003') {
        cleanup();
        reject(new Error('Cancelled'));
        return;
      }
      if (key === '\r' || key === '\n') {
        stdout.write('\n');
        cleanup();
        resolve(value);
        return;
      }
      if (key === '\u007f' || key === '\b') {
        if (value.length) {
          value = value.slice(0, -1);
          stdout.write('\b \b');
        }
        return;
      }
      if (key.length === 1 && key >= ' ') {
        value += key;
        stdout.write('*');
      }
    };

    function cleanup() {
      stdin.removeListener('data', onKey);
      stdin.setRawMode(false);
      stdin.pause();
    }

    stdin.on('data', onKey);
  });
}

async function main() {
  const store = openDatabase();
  try {
    assertMigrationsCurrent(store);

    if (store.users.list({ role: ROLES.ADMIN }).length) {
      throw new Error('An administrator account already exists');
    }

    const fullName = cleanText(await askLine('Full name: '), 'Full name', {
      required: true,
      max: 160,
    });
    const rawLoginName = await askLine('Login name [admin]: ');
    const loginName = cleanLoginName(rawLoginName.trim() || 'admin');
    if (store.users.byLogin(loginName)) {
      throw new Error(`The login name "${loginName}" is already in use`);
    }

    const password = cleanPassword(await askSecret('Password: '));
    const confirmation = await askSecret('Confirm password: ');
    if (password !== confirmation) throw new Error('Passwords do not match');

    const result = store.transaction(() => {
      const created = store.users.createStaff(
        fullName,
        loginName,
        hashPassword(password),
        ROLES.ADMIN,
        now(),
      );
      const id = Number(created.lastInsertRowid);
      store.audit.create(null, 'ADMIN_CREATED', 'USER', id, '', now());
      return id;
    });

    console.log(`Administrator "${loginName}" created successfully.`);
    console.log('Keep the password private. No temporary password is required.');
  } finally {
    store.db.close();
  }
}

main().catch((error) => {
  console.error(`Could not create administrator: ${error.message}`);
  process.exitCode = 1;
});
