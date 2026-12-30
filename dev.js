import { spawn } from 'node:child_process';

const children = [];

function run(args) {
  const child = spawn(process.execPath, args, {
    stdio: 'inherit',
    cwd: process.cwd(),
  });
  children.push(child);
  return child;
}

const migration = spawn(process.execPath, ['backend/migrate.js'], {
  stdio: 'inherit',
  cwd: process.cwd(),
});

migration.on('exit', (code) => {
  if (code !== 0) process.exit(code ?? 1);
  run(['backend/server.js']);
  const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js'], {
    stdio: 'inherit',
    cwd: process.cwd(),
  });
  children.push(vite);
});

function shutdown() {
  for (const child of children) child.kill('SIGTERM');
  migration.kill('SIGTERM');
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
