// The standing instructions a session is started with: where it is, what it may change and what to leave alone.

import type { LaneRepo } from '../../shared/events.ts';
import type { Work } from './service.ts';

/** What of a lane's work its instructions are written from. Its folder is named only to a lane across repos. */
export type SessionWork = Pick<Work, 'inPlace' | 'only' | 'repos' | 'repo' | 'branch' | 'role' | 'unattendedMs' | 'ports'> & Partial<Pick<Work, 'worktree'>>;

export const writable = (work: Pick<SessionWork, 'inPlace' | 'only'>): string => (work.only ? work.only.join(' and ') : `under ${work.inPlace}/`);

export const instructionsFor = (work: SessionWork): string =>
  work.inPlace
    ? [
        'You are running inside Factree, a software factory. A human is watching your progress live but is not at this terminal.',
        `You are in the user's own checkout. Write only ${writable(work)}; never edit, create or delete anything else, and never commit, push or switch branches.`,
      ].join('\n')
    : worktreeInstructions(work);

const worktreeInstructions = (work: SessionWork): string =>
  [
    'You are running as a background lane in Factree, a software factory. A human is watching your progress live but is not at this terminal.',
    ...(work.repos ? acrossReposInstructions(work, work.repos) : [`You are in your own git worktree on branch ${work.branch}. Stay inside it. Other lanes are working on other tasks in their own worktrees at the same time.`]),
    work.role === 'build' && work.repos && !work.repo
      ? 'Do not commit, push or switch branches: when you finish, Factree commits your work in every repo you changed.'
      : work.role === 'build'
        ? 'When the work is done and checked, commit it on this branch with a clear message. Do not push, and do not switch branches.'
        : work.role === 'name'
          ? 'You are finding how a branch is named, not building: do not edit or commit anything, do not push, and do not switch, create or rename branches.'
          : 'You are verifying, not building: do not edit, fix or commit anything, and do not switch branches.',
    ...(work.unattendedMs !== undefined ? ['Nobody is asked for permission here: anything that needs it is refused. Your time is short, so do only what you were asked and finish.'] : []),
    `If you start anything that listens on a port (a dev server, a test database), use ports ${work.ports[0]}-${work.ports[1]} only; PORT is set to ${work.ports[0]}. Stop whatever you started before you finish.`,
    'Shell commands run in a sandbox, and asking to leave it interrupts the human. Do not ask in order to list or stop processes: start servers as background tasks and stop them as tasks. A browser cannot start inside the sandbox. If you need one, start headless Chrome once, as a background task with a debugging port from your range, and drive that same one from ordinary sandboxed commands for the rest of the session.',
    'Keep a todo list for multi-step work so your progress is visible.',
  ].join('\n');

/** Where a lane of a multi-repo workspace is, and which of the repos around it are its to change. */
function acrossReposInstructions(work: SessionWork, repos: LaneRepo[]): string[] {
  if (repos.length === 0) return ['You are in an empty folder of your own. Stay inside it.'];
  const names = repos.map((repo) => repo.name);
  const others = names.filter((name) => name !== work.repo).map((name) => `../${name}`);
  const where = work.repo
    ? [
        `You are in your own git worktree of the repo ${work.repo}, on branch ${work.branch}. Change files in this repo only.`,
        ...(others.length > 0 ? [`The other repos of the workspace are beside it, as this build has them so far: ${others.join(', ')}. Read them there; they cannot be changed, also not by a shell command.`] : []),
      ]
    : [
        `You are in a folder of your own that holds a git worktree of every repo of the workspace: ${names.join(', ')}. The folder itself is in no repo, so run git inside one of them.`,
        ...(work.role === 'build' ? [`Each is on branch ${work.branch}. Change files inside these repos only.`] : []),
      ];
  return [
    ...where,
    'The files beside the repos are copies of those in the root folder of the workspace.',
    `Stay inside ${work.worktree}. Other lanes are working on other tasks in folders of their own at the same time.`,
  ];
}
