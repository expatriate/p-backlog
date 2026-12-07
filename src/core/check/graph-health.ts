import { hasCodeGraph, openCodeGraph, type CodeGraph, type GraphFileState } from "../code-review-graph/graph-db";
import type { Project, Task } from "../model/types";
import { sourcePath } from "../model/source";
import { sourceRange } from "./anchor";
import { isReviewable } from "./reviewed-task";
import { projectCheckouts, recordedSourceRepos, settledSourceRepos, tasksByCheckout } from "./project-repo";
import { readMarkCommits } from "./project-review";
import { fileHashes, symbolLookup, symbolOfSource, type FileHashes } from "./symbol-filter";

export type GraphState = "none" | "unreadable" | "stale" | "fresh";

export type GraphHealth = { state: GraphState; pinned: number; resolved: number };

export async function projectGraphHealth(project: Project, tasks: readonly Task[], home: string, root: string): Promise<GraphHealth> {
  const checkouts = await projectCheckouts(project, { home, onUnreadable: ignoreReadError, workingRoots: null });
  const pinned = pinnedTasks(tasks.filter((task) => task.projectId === project.id));
  if (project.repos.length <= 1 || checkouts.length === 0) return pinnedGraphHealth(checkouts[0]?.path, pinned);

  const marks = await readMarkCommits(root, project.id, ignoreReadError);
  const repos = checkouts.length < project.repos.length ? recordedSourceRepos(checkouts, pinned, marks) : settledSourceRepos(await tasksByCheckout(checkouts, pinned, marks));
  const health = checkouts.map(({ path }) =>
    pinnedGraphHealth(
      path,
      pinned.filter((task) => repos.get(task.id) === path),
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

export function graphHealth(repo: string | undefined, tasks: readonly Task[]): GraphHealth {
  return pinnedGraphHealth(repo, pinnedTasks(tasks));
}

function pinnedGraphHealth(repo: string | undefined, pinned: readonly Task[]): GraphHealth {
  const unusable = (state: GraphState): GraphHealth => ({ state, pinned: pinned.length, resolved: 0 });
  if (repo === undefined || !hasCodeGraph(repo)) return unusable("none");
  const graph = openCodeGraph(repo);
  if (graph === null) return unusable("unreadable");
  try {
    const hashOf = fileHashes(repo, ignoreReadError);
    const symbolAt = symbolLookup(graph, hashOf);
    const resolved = pinned.filter((task) => symbolOfSource(symbolAt, task.source) !== null).length;
    return { state: isStale(graph, pinned, hashOf) ? "stale" : "fresh", pinned: pinned.length, resolved };
  } finally {
    graph.close();
  }
}

function pinnedTasks(tasks: readonly Task[]): Task[] {
  return tasks.filter((task) => isReviewable(task) && sourceRange(task.source) !== null);
}

function isStale(graph: CodeGraph, pinned: readonly Task[], hashOf: FileHashes): boolean {
  const states = sourcePaths(pinned).map((path): GraphFileState => {
    const hash = hashOf(path);
    return hash === null ? "absent" : graph.fileState(path, hash);
  });
  const count = (state: GraphFileState) => states.filter((candidate) => candidate === state).length;
  return count("changed") > count("fresh");
}

function sourcePaths(tasks: readonly Task[]): string[] {
  return [...new Set(tasks.flatMap((task) => (task.source === undefined ? [] : [sourcePath(task.source)])))];
}
