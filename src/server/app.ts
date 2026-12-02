// Composition root: wires the log, the lanes and the HTTP server for one repo.

import { mkdir } from 'node:fs/promises';
import type { Server } from 'node:http';
import path from 'node:path';
import { HOME_DIR } from '../shared/home.ts';
import { EventLog } from './eventlog/store.ts';
import { excludeLocally, git, headCommit } from './git/repo.ts';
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
  const home = path.join(options.repoRoot, HOME_DIR);
  await mkdir(home, { recursive: true });
  await excludeLocally(options.repoRoot, `${HOME_DIR}/`);

  const maxLanes = options.maxLanes ?? 6;
  const log = new EventLog(path.join(home, 'events.db'));
  const lanes = new LaneService({
    log,
    runtime: options.runtime,
    repoRoot: options.repoRoot,
    home,
    baseRef: () => headCommit(options.repoRoot),
    maxLanes,
    askBeforeCommands: options.askBeforeCommands,
  });
  lanes.recoverInterrupted();
  const person = (await git(options.repoRoot, 'config', 'user.name').catch(() => '')) || 'you';
  const verifier = new Verifier(log, lanes, home);
  const planner = new Planner(log, lanes, options.repoRoot, person);
  const tasks = new TaskBuilds(log, lanes, taskBrief, options.buildModel);
  const approvals = new Approvals(log);
  const builds = new SpecBuilds(log, lanes, planner, tasks, approvals, person);
  const specs = new SpecWatcher(log, options.repoRoot);
  const flow = new Flow(log, specs, approvals, planner);
  const unwatch = [verifier.watch(), planner.watch(), tasks.watch(), builds.watch(), flow.watch()];
  const namer = new Namer(lanes, options.repoRoot);
  const pullRequests = options.pullRequests === false ? null : new PullRequests(log, options.repoRoot, namer, options.pullRequests);
  if (pullRequests) unwatch.push(pullRequests.watch());
  await specs.start();
  await tasks.resume();

  const server = createHttpServer({
    log,
    lanes,
    landing: new Landing(log, options.repoRoot),
    builds,
    flow,
    deleter: new SpecDeleter(log, lanes, specs, options.repoRoot),
    approver: person,
    writer: new SpecWriter(log, lanes, options.repoRoot),
    verifier,
    webRoot: options.webRoot,
    devOrigin: options.devOrigin,
    buildModel: options.buildModel,
    meta: {
      repo: path.basename(options.repoRoot),
      root: options.repoRoot,
      runtime: options.runtime.name,
      permissionMode: options.permissionMode,
      maxLanes,
    },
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
