// Composition root: wires the log, the lanes and the HTTP server for one workspace.

import { mkdir } from 'node:fs/promises';
import type { Server } from 'node:http';
import path from 'node:path';
import { HOME_DIR } from '../shared/home.ts';
import { Parent } from './conversation/parent.ts';
import { EventLog } from './eventlog/store.ts';
import { excludeLocally, git, headCommit } from './git/repo.ts';
import { findWorkspace, NO_WORKSPACE } from './git/workspace.ts';
import { createHttpServer } from './http/server.ts';
import { Landing } from './lanes/landing.ts';
import { LaneService } from './lanes/service.ts';
import { TaskBuilds } from './lanes/tasks.ts';
import { Approvals } from './specs/approvals.ts';
import { Namer } from './ship/namer.ts';
import { PullRequests, type Gh } from './ship/pull-requests.ts';
import { SpecBuilds } from './specs/builds.ts';
import { Flow } from './specs/flow.ts';
import { SpecDeleter } from './specs/deleter.ts';
import { Planner } from './specs/planner.ts';
import { taskBrief } from './specs/task-brief.ts';
import { SpecWatcher } from './specs/watcher.ts';
import { SpecWriter } from './specs/writer.ts';
import { Verifier } from './verify/verifier.ts';
import type { Runtime } from './runtime/runtime.ts';

export interface AppOptions {
  /** The folder served: a git repo, or a folder with git repos directly below it. */
  repoRoot: string;
  runtime: Runtime;
  permissionMode: string;
  maxLanes?: number;
  askBeforeCommands?: boolean;
  /** The model build agents are first started on. Absent: the person's Claude Code default. */
  buildModel?: string;
  /** false: never open pull requests. A function: the GitHub CLI to use (tests). */
  pullRequests?: false | Gh;
  webRoot: string;
  devOrigin?: string;
}

export interface App {
  server: Server;
  log: EventLog;
  lanes: LaneService;
  /** Approval on its own, without the flow that follows it. For setting a scene in tests. */
  approvals: Approvals;
  specs: SpecWatcher;
  /** Resolves when no landed task is being combined and no task is being started. */
  settled(): Promise<void>;
  close(): Promise<void>;
}

export async function createApp(options: AppOptions): Promise<App> {
  const workspace = await findWorkspace(options.repoRoot);
  if (!workspace) throw new Error(NO_WORKSPACE);
  const { root } = workspace;
  const home = path.join(root, HOME_DIR);
  await mkdir(home, { recursive: true });
  // A folder above the repos is in no repo, so there is nothing to keep `.factree/` out of.
  if (!workspace.multi) await excludeLocally(root, `${HOME_DIR}/`);

  const maxLanes = options.maxLanes ?? 6;
  const log = new EventLog(path.join(home, 'events.db'));
  const lanes = new LaneService({
    log,
    runtime: options.runtime,
    repoRoot: root,
    workspace,
    home,
    baseRef: () => headCommit(root),
    maxLanes,
    askBeforeCommands: options.askBeforeCommands,
  });
  lanes.recoverInterrupted();
  const person = (await git(root, 'config', 'user.name').catch(() => '')) || 'you';
  const verifier = new Verifier(log, lanes, home);
  const planner = new Planner(log, lanes, workspace, person);
  const tasks = new TaskBuilds(log, lanes, taskBrief, workspace, options.buildModel);
  const approvals = new Approvals(log);
  const builds = new SpecBuilds(log, lanes, planner, tasks, approvals, person);
  const parent = new Parent({ log, lanes, runtime: options.runtime, root, settled: () => tasks.idle() });
  parent.recover();
  const specs = new SpecWatcher(log, root);
  const flow = new Flow(log, specs, approvals, planner);
  const unwatch = [parent.watch(), verifier.watch(), planner.watch(), tasks.watch(), builds.watch(), flow.watch()];
  const namer = new Namer(lanes);
  const pullRequests = options.pullRequests === false ? null : new PullRequests(log, workspace, namer, options.pullRequests);
  if (pullRequests) unwatch.push(pullRequests.watch());
  await specs.start();
  await tasks.resume();

  const server = createHttpServer({
    log,
    lanes,
    landing: new Landing(log, workspace),
    builds,
    flow,
    parent,
    deleter: new SpecDeleter(log, lanes, specs, workspace),
    approver: person,
    writer: new SpecWriter(log, lanes, root),
    verifier,
    webRoot: options.webRoot,
    devOrigin: options.devOrigin,
    buildModel: options.buildModel,
    meta: async () => ({
      repo: path.basename(root),
      root,
      repos: workspace.multi ? (await workspace.repos()).map((repo) => repo.name) : null,
      runtime: options.runtime.name,
      permissionMode: options.permissionMode,
      maxLanes,
    }),
  });

  return {
    server,
    log,
    lanes,
    approvals,
    specs,
    settled: async () => {
      await tasks.idle();
      await pullRequests?.idle();
    },
    async close() {
      specs.stop();
      for (const stop of unwatch) stop();
      namer.close();
      await parent.idle();
      lanes.stopAll();
      await lanes.idle();
      await tasks.idle();
      await pullRequests?.idle();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      log.close();
    },
  };
}
