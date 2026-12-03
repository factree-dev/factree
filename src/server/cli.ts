#!/usr/bin/env node
// `npx factree`: start the factory for the repo you are standing in, or the repos directly below, and open The Line.

import { spawn } from 'node:child_process';
import type { Server } from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk';
import { writeFile, rm } from 'node:fs/promises';
import { findWorkspace, NO_WORKSPACE, type Workspace } from './git/workspace.ts';
import { approveSpec, checkSpecs, serverFile } from './spec-commands.ts';
import { ClaudeRuntime } from './runtime/claude.ts';
import { FakeRuntime } from './runtime/fake.ts';
import type { Runtime } from './runtime/runtime.ts';

const HELP = `factree — the software factory you actually enjoy using

Usage: npx factree [options]        start the factory for this repo, or for the repos in this folder, and open The Line
       npx factree check [spec-id]  validate .factree/specs/<id>/spec.md (all specs when no id is given)
       npx factree approve <spec-id>  approve a spec with the running factory

  --port <n>              port to listen on (default 4747, or the next free one)
  --no-open               do not open the browser
  --max-lanes <n>         lanes that may run at once; more wait their turn (default 6)
  --build-model <m>       model that build agents start on (default sonnet); "default" means your
                          Claude Code default, which retries and fixes always use
  --permission-mode <m>   how lanes ask before acting: acceptEdits (default), default,
                          auto, bypassPermissions
  --no-pr                 do not open a pull request when a build is proved; its branch is left for you
  --ask-before-commands   ask before each shell command an agent runs. By default commands run
                          without asking, confined by the OS sandbox to the agent's own folder
  --use-api-key           bill lanes to ANTHROPIC_API_KEY from your shell instead of
                          your Claude Code login (the default)
  -h, --help              show this
`;

const PERMISSION_MODES: PermissionMode[] = ['acceptEdits', 'default', 'auto', 'bypassPermissions'];
const PORT_ATTEMPTS = 20;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    options: {
      port: { type: 'string' },
      'no-open': { type: 'boolean', default: false },
      'permission-mode': { type: 'string', default: 'acceptEdits' },
      'max-lanes': { type: 'string', default: '6' },
      'build-model': { type: 'string', default: 'sonnet' },
      'no-pr': { type: 'boolean', default: false },
      'ask-before-commands': { type: 'boolean', default: false },
      'use-api-key': { type: 'boolean', default: false },
      'dev-origin': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });
  if (values.help) return void process.stdout.write(HELP);

  const permissionMode = values['permission-mode'] as PermissionMode;
  if (!PERMISSION_MODES.includes(permissionMode)) fail(`Unknown --permission-mode "${permissionMode}". Use one of: ${PERMISSION_MODES.join(', ')}.`);
  const port = values.port === undefined ? undefined : Number(values.port);
  if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) fail(`--port must be a port number, got "${values.port}".`);

  const [command, target] = positionals;
  if (command === 'check' || command === 'approve') {
    const workspace = await findWorkspace(process.cwd());
    if (!workspace) fail(NO_WORKSPACE);
    if (command === 'approve' && !target) fail('Say which spec: factree approve <spec-id>.');
    process.exit(command === 'check' ? await checkSpecs(workspace.root, target) : await approveSpec(workspace.root, target!));
  }
  if (command !== undefined) fail(`Unknown command "${command}". Try --help.`);

  const maxLanes = Number(values['max-lanes']);
  if (!(Number.isInteger(maxLanes) && maxLanes > 0)) fail(`--max-lanes must be a whole number above zero, got "${values['max-lanes']}".`);
  const buildModel = values['build-model'].trim();
  if (buildModel === '') fail('--build-model must name a model, or be "default".');

  const workspace = await findWorkspace(process.cwd());
  if (!workspace) fail(NO_WORKSPACE);
  const { root } = workspace;

  const runtime: Runtime =
    process.env.FACTREE_RUNTIME === 'fake' ? new FakeRuntime(Number(process.env.FACTREE_FAKE_STEP_MS ?? 1200)) : new ClaudeRuntime(permissionMode, values['use-api-key'], path.resolve(import.meta.dirname, '../../plugins/factree'));

  quietSqliteWarning();
  const { createApp } = await import('./app.ts');
  const app = await createApp({
    repoRoot: root,
    runtime,
    permissionMode,
    maxLanes,
    buildModel: buildModel === 'default' ? undefined : buildModel,
    askBeforeCommands: values['ask-before-commands'],
    pullRequests: values['no-pr'] ? false : undefined,
    webRoot: path.resolve(import.meta.dirname, '../web'),
    devOrigin: values['dev-origin'],
  });
  const listening = await listen(app.server, port ?? 4747, port === undefined ? PORT_ATTEMPTS : 1);
  const url = `http://localhost:${listening}`;
  await writeFile(serverFile(root), JSON.stringify({ port: listening, pid: process.pid }));
  const repos = workspace.multi ? await reposOf(workspace) : '';
  console.log(`\n  factree · ${path.basename(root)}\n${repos}  The Line → ${url}\n  runtime ${runtime.name} · up to ${maxLanes} lanes · permissions ${permissionMode} · billing ${values['use-api-key'] ? 'API key' : 'Claude login'} · build model ${buildModel}\n`);
  if (!values['no-open']) openBrowser(url);

  let closing = false;
  const shutdown = () => {
    if (closing) process.exit(1);
    closing = true;
    console.log('\n  stopping lanes…');
    void app
      .close()
      .then(() => rm(serverFile(root), { force: true }))
      .then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

/** The start message's lines on which repos belong, and which folders do not and why. */
async function reposOf(workspace: Workspace): Promise<string> {
  const names = (await workspace.repos()).map((repo) => repo.name);
  const leftOut = await workspace.leftOut();
  return [`repos ${names.join(', ') || 'none yet'}`, ...leftOut.map(({ name, why }) => `${name} left out: ${why}`)].map((line) => `  ${line}\n`).join('');
}

/** Bind to loopback only; walk forward from `port` when it is taken. */
async function listen(server: Server, port: number, attempts: number): Promise<number> {
  for (let candidate = port; candidate < port + attempts; candidate++) {
    const bound = await new Promise<boolean>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => (error.code === 'EADDRINUSE' ? resolve(false) : reject(error));
      server.once('error', onError);
      server.listen(candidate, '127.0.0.1', () => {
        server.off('error', onError);
        resolve(true);
      });
    });
    if (bound) return candidate;
  }
  return fail(`Port ${port} is in use. Pick another with --port.`);
}

function openBrowser(url: string): void {
  const [command, ...args] = process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['cmd', '/c', 'start', '', url] : ['xdg-open', url];
  spawn(command!, args, { stdio: 'ignore', detached: true })
    .on('error', () => {})
    .unref();
}

/** node:sqlite works but still announces itself as experimental on every start. */
function quietSqliteWarning(): void {
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (String(warning).includes('SQLite is an experimental feature')) return;
    (emit as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
}

function fail(message: string): never {
  console.error(`factree: ${message}`);
  process.exit(1);
}

main().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
