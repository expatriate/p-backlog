import { isWithin } from "../model/source";
import type { KnownCommits } from "./candidates";
import type { Task } from "../model/types";
import type { Commit, RepoFacts } from "./repo-facts";
import { reviewMark } from "./reviewed-task";

export type LateCommits = ReadonlyMap<string, readonly Commit[]>;

export type SourceHistory = { facts: RepoFacts; late: LateCommits; knownCommits?: KnownCommits };

export function changesSinceMark({ facts, late }: SourceHistory, task: Task, path: string): { commits: Commit[]; uncommitted: boolean } {
  const mark = reviewMark(task);
  const commits = [...commitsTouching(facts.commits, path, { after: mark }), ...(late.get(task.id) ?? [])];
  const uncommitted = [...facts.dirtyModifiedAt].some(([file, modifiedAt]) => isWithin(file, path) && modifiedAt > mark);
  return { commits, uncommitted };
}

type CommitWindow = { after: number } | { until: number };

export function commitsTouching(commits: readonly Commit[], path: string, window: CommitWindow): Commit[] {
  return commits.filter((commit) => {
    const date = Date.parse(commit.date);
    return ("after" in window ? date > window.after : date <= window.until) && touches(commit, path);
  });
}

function touches(commit: Commit, path: string): boolean {
  return commit.files.some((file) => isWithin(file.path, path) || (file.renamedFrom !== undefined && isWithin(file.renamedFrom, path)));
}
