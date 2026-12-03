import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FactoryEvent } from '../src/shared/events.ts';
import type { EventLog } from '../src/server/eventlog/store.ts';

/** A git repo in this folder (made when it is missing), with one commit unless told otherwise. */
export function initRepo(root: string, commit = true): void {
  mkdirSync(root, { recursive: true });
  const run = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 'test@example.com');
  run('config', 'user.name', 'Test');
  run('config', 'commit.gpgsign', 'false');
  if (!commit) return;
  writeFileSync(path.join(root, 'README.md'), '# test\n');
  run('add', '.');
  run('commit', '-q', '-m', 'init');
}

/** A throwaway git repo with one commit. */
export function tempRepo(): { root: string; cleanup: () => void } {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'factree-test-')));
  initRepo(root);
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** A throwaway folder that is in no git repo and holds a repo with one commit under each of these names. */
export function tempWorkspace(names: string[]): { root: string; cleanup: () => void } {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'factree-workspace-')));
  for (const name of names) initRepo(path.join(root, name));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Resolves with the first event (already logged or yet to come) that matches. */
export function waitFor(log: EventLog, match: (event: FactoryEvent) => boolean, timeoutMs = 5000): Promise<FactoryEvent> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('timed out waiting for an event'));
    }, timeoutMs);
    const check = (event: FactoryEvent) => {
      if (!match(event)) return false;
      clearTimeout(timer);
      unsubscribe();
      resolve(event);
      return true;
    };
    const unsubscribe = log.subscribe(check);
    log.since(0).some(check);
  });
}
