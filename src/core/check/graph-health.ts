import { setImmediate } from "node:timers/promises";
import { hasCodeGraph, openCodeGraph } from "../code-review-graph/graph-db";
import type { Project, Task } from "../model/types";
import { sourcePath } from "../model/source";
import { sourceRange } from "./anchor";
import { isReviewable } from "./reviewed-task";
import { projectCheckouts, recordedSourceRepos, settledSourceRepos, tasksByCheckout } from "./project-repo";
import { readMarkCommits } from "./project-review";
import { fileHashes, symbolLookup, symbolOfSource } from "./symbol-filter";

export type GraphState = "none" | "unreadable" | "stale" | "fresh";

export type GraphHealth = { state: GraphState; pinned: number; resolved: number };

export async function projectGraphHealth(project: Project, tasks: readonly Task[], home: string, root: string): Promise<GraphHealth> {
  const checkouts = await projectCheckouts(project, { home, onUnreadable: ignoreReadError, workingRoots: null });
  const pinned = pinnedTasks(tasks.filter((task) => task.projectId === project.id));
  if (project.repos.length <= 1 || checkouts.length === 0) return pinnedGraphHealth(checkouts[0]?.path, pinned);

  const marks = await readMarkCommits(root, project.id, ignoreReadError);
  const repos = checkouts.length < project.repos.length ? recordedSourceRepos(checkouts, pinned, marks) : settledSourceRepos(await tasksByCheckout(checkouts, pinned, marks));
  const health = await Promise.all(
    checkouts.map(({ path }) =>
      pinnedGraphHealth(
        path,
        pinned.filter((task) => repos.get(task.id) === path),
      ),
    ),
  );
  const states: GraphState[] = ["stale", "fresh", "unreadable"];
  return {
    state: states.find((state) => health.some((graph) => graph.state === state)) ?? "none",
    pinned: pinned.length,
    resolved: health.reduce((sum, graph) => sum + graph.resolved, 0),
  };
}

function ignoreReadError(): void {}

export function graphHealth(repo: string | undefined, tasks: readonly Task[]): Promise<GraphHealth> {
  return pinnedGraphHealth(repo, pinnedTasks(tasks));
}

const TASKS_PER_TURN = 8;

async function pinnedGraphHealth(repo: string | undefined, pinned: readonly Task[]): Promise<GraphHealth> {
  const unusable = (state: GraphState): GraphHealth => ({ state, pinned: pinned.length, resolved: 0 });
  if (repo === undefined || !hasCodeGraph(repo)) return unusable("none");
  const graph = openCodeGraph(repo, "snapshot");
  if (graph === null) return unusable("unreadable");
  try {
    const hashOf = fileHashes(repo, ignoreReadError);
    const symbolAt = symbolLookup(graph, hashOf);
    const seenPaths = new Set<string>();
    const counts = { fresh: 0, changed: 0, absent: 0 };
    let resolved = 0;
    for (const [index, task] of pinned.entries()) {
      if (index > 0 && index % TASKS_PER_TURN === 0) await setImmediate();
      if (task.source === undefined) continue;
      if (symbolOfSource(symbolAt, task.source) !== null) resolved++;
      const path = sourcePath(task.source);
      if (seenPaths.has(path)) continue;
      seenPaths.add(path);
      const hash = hashOf(path);
      const state = hash === null ? "absent" : graph.fileState(path, hash);
      counts[state]++;
    }
    return { state: counts.changed > counts.fresh ? "stale" : "fresh", pinned: pinned.length, resolved };
  } finally {
    graph.close();
  }
}

function pinnedTasks(tasks: readonly Task[]): Task[] {
  return tasks.filter((task) => isReviewable(task) && sourceRange(task.source) !== null);
}
