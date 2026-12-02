import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FactoryEvent } from '../src/shared/events.ts';
import type { EventLog } from '../src/server/eventlog/store.ts';

/** A throwaway git repo with one commit. */
export function tempRepo(): { root: string; cleanup: () => void } {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'factree-test-')));
  const run = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 'test@example.com');
  run('config', 'user.name', 'Test');
  run('config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(root, 'README.md'), '# test\n');
  run('add', '.');
  run('commit', '-q', '-m', 'init');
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
