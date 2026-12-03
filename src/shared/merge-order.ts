// In which order the pull requests of a build across repos are to be merged, read from its plan. Pure: no I/O, no clock.

import type { PlanTask } from './events.ts';

export interface MergeOrder {
  /** `after`: the listed repos it directly depends on that come before it. */
  order: { repo: string; after: string[] }[];
  /** Repos that depend on each other, each group in merge order. */
  circles: string[][];
}

/**
 * A repo comes after every repo its tasks depend on, and otherwise by its lowest task number; a repo with no task
 * comes last, by name. Repos that depend on each other cannot all come after one another: they are a circle, which
 * as a whole comes after what any of them depends on. A dependency that runs through tasks of a repo not listed
 * still counts, as if it were direct.
 */
export function mergeOrder(tasks: PlanTask[], repos: string[]): MergeOrder {
  const needs = new Map(repos.map((repo) => [repo, directNeeds(tasks, repo, new Set(repos))]));
  const reach = new Map([...needs.keys()].map((repo) => [repo, reachable(needs, repo)]));
  const inCircle = (a: string, b: string) => reach.get(a)!.has(b) && reach.get(b)!.has(a);

  const waiting = [...needs.keys()].sort((a, b) => lowestTask(tasks, a) - lowestTask(tasks, b) || (a < b ? -1 : 1));
  const placed: string[] = [];
  while (waiting.length > 0) {
    // Everything it needs, at any distance, is placed or in its own circle. There is always one such repo.
    const next = waiting.findIndex((repo) => [...reach.get(repo)!].every((need) => placed.includes(need) || inCircle(repo, need)));
    placed.push(...waiting.splice(next, 1));
  }

  const circles: string[][] = [];
  for (const repo of placed) {
    if (circles.some((circle) => circle.includes(repo))) continue;
    const circle = placed.filter((other) => other === repo || inCircle(repo, other));
    if (circle.length > 1) circles.push(circle);
  }
  return {
    order: placed.map((repo, at) => ({ repo, after: placed.slice(0, at).filter((other) => needs.get(repo)!.has(other)) })),
    circles,
  };
}

const repoOf = (task: PlanTask): string => task.repo ?? '';

/** By number, so that T10 comes after T2. A repo with no task gets a finite number, so that two of them compare as equal. */
const lowestTask = (tasks: PlanTask[], repo: string): number =>
  Math.min(Number.MAX_SAFE_INTEGER, ...tasks.filter((task) => repoOf(task) === repo).map((task) => Number(task.id.replace(/\D/g, ''))));

/** The other listed repos that the repo's tasks depend on, with no listed repo in between. */
function directNeeds(tasks: PlanTask[], repo: string, listed: Set<string>): Set<string> {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const found = new Set<string>();
  const seen = new Set<string>();
  const follow = tasks.filter((task) => repoOf(task) === repo).flatMap((task) => task.dependsOn);
  for (const id of follow) {
    const task = byId.get(id);
    if (!task || seen.has(id)) continue;
    seen.add(id);
    if (!listed.has(repoOf(task))) follow.push(...task.dependsOn);
    else if (repoOf(task) !== repo) found.add(repoOf(task));
  }
  return found;
}

/** Every repo it needs, at any distance; itself too, when it is in a circle. */
function reachable(needs: Map<string, Set<string>>, repo: string): Set<string> {
  const found = new Set(needs.get(repo));
  // A set also visits what is added while it is walked.
  for (const need of found) for (const further of needs.get(need)!) found.add(further);
  return found;
}
