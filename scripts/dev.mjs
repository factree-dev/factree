// Dev loop: the server (restarting on change) and Vite side by side.
// Open http://localhost:5173 — Vite proxies /api to the server.
import { spawn } from 'node:child_process';

const port = process.env.FACTREE_PORT ?? '4747';
const run = (cmd, args) =>
  spawn(cmd, args, { stdio: 'inherit', env: { ...process.env, FACTREE_PORT: port } });

const children = [
  run('npx', ['tsx', 'watch', 'src/server/cli.ts', '--no-open', '--port', port, '--dev-origin', 'http://localhost:5173']),
  run('npx', ['vite']),
];
const stop = () => children.forEach((c) => c.kill());
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
children.forEach((c) => c.on('exit', stop));
