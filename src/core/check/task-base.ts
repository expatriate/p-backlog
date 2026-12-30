import { asGitRunner, cloneCompletenessOf, headAncestryOf, runGitOutcome, type CloneCompleteness, type GitOutcomeRunner, type HeadAncestry, type RepoGit } from "../git/run";
import type { Task } from "../model/types";
import { remembered } from "../remembered";
import { landingState, type LandingCache, type LandingOf } from "./landed-content";
import { diffsFrom, diffsSince, renamesFrom, headCommitsAt, headLineOf, type CommitLookup, type DiffFrom, type FileDiff, type HeadAncestryOf, type HeadLine } from "./repo-facts";
import { commitAtMark, reviewMark, type MarkCommits } from "./reviewed-task";

type MarkLine = Exclude<HeadLine, "missing">;

export type TaskBase = { kind: "exact"; commit: string } | { kind: "approximate"; since: Date; markLine: MarkLine } | { kind: "unknown" };

export type TaskBases = {
  markCommit: (task: Task) => Promise<CommitLookup>;
  baseOf: (task: Task) => Promise<TaskBase>;
  diffSinceBase: (task: Task, path: string) => Promise<FileDiff | null>;
  renamedSinceBase: (task: Task, path: string) => Promise<string | undefined>;
  diffFrom: DiffFrom;
  ancestry: HeadAncestryOf;
  landing: LandingOf;
  cloneCompleteness: () => Promise<CloneCompleteness>;
};

export function taskBases(repo: string, marks: MarkCommits, gitOutcome: GitOutcomeRunner = runGitOutcome, landingCache?: LandingCache): TaskBases {
  const git = asGitRunner(gitOutcome);
  const diffFrom = diffsFrom(repo, git);
  const diffSince = diffsSince(repo, git, diffFrom);
  const headCommitAt = headCommitsAt(repo, git);
  const ancestries = new Map<string, Promise<HeadAncestry>>();
  const ancestry: HeadAncestryOf = (commit) => remembered(ancestries, commit, () => headAncestryOf(gitOutcome, repo, commit));
  const landing: LandingOf = (tip) => landingState(repo, tip, git, landingCache);
  const headLine = headLineOf(repo, gitOutcome, ancestry, landing);
  let completeness: Promise<CloneCompleteness> | undefined;
  const cloneCompleteness = () => (completeness ??= cloneCompletenessOf(git, repo));

  const markCommits = new Map<string, Promise<CommitLookup>>();
  const markCommit = (task: Task) =>
    remembered(markCommits, task.id, async (): Promise<CommitLookup> => {
      const reflogCommit = () => headCommitAt(new Date(reviewMark(task)));
      const recorded = commitAtMark(task, marks);
      if (recorded === undefined) return reflogCommit();
      const found: CommitLookup = { kind: "found", commit: recorded };
      const line = await headLine(recorded);
      if (line === "missing") {
        const fromReflog = await reflogCommit();
        return fromReflog.kind === "found" && (await headLine(fromReflog.commit)) === "other-branch" ? found : fromReflog;
      }
      if (line === "other-branch" && task.verified !== undefined) return reflogCommit();
      return found;
    });

  const bases = new Map<string, Promise<TaskBase>>();
  const baseOf = (task: Task) =>
    remembered(bases, task.id, async (): Promise<TaskBase> => {
      const since = new Date(reviewMark(task));
      const noCommitAtMark = async (): Promise<TaskBase> => ({ kind: "approximate", since, markLine: (await cloneCompleteness()) === "full" ? "this-line" : "unknown" });
      const lookup = await markCommit(task);
      if (lookup.kind === "none") return noCommitAtMark();
      if (lookup.kind === "unknown") return { kind: "unknown" };
      const { commit } = lookup;
      const line = await headLine(commit);
      switch (line) {
        case "this-line":
          return { kind: "exact", commit };
        case "other-branch":
          return { kind: "approximate", since, markLine: line };
        case "missing":
          return noCommitAtMark();
        case "unknown":
          return { kind: "unknown" };
      }
    });

  const diffSinceBase = async (task: Task, path: string) => {
    const base = await baseOf(task);
    switch (base.kind) {
      case "exact":
        return diffFrom(path, base.commit);
      case "approximate":
        return diffSince(path, base.since);
      case "unknown":
        return null;
    }
  };

  return { markCommit, baseOf, diffSinceBase, renamedSinceBase: renameLookup({ git, repo }, baseOf), diffFrom, ancestry, landing, cloneCompleteness };
}

function renameLookup(view: RepoGit, baseOf: TaskBases["baseOf"]): TaskBases["renamedSinceBase"] {
  const renames = new Map<string, Promise<Map<string, string>>>();
  return async (task, path) => {
    const base = await baseOf(task);
    if (base.kind !== "exact") return;
    const moves = await remembered(renames, base.commit, () => renamesFrom(view, base.commit));
    return moves.get(path);
  };
}

export function markLineOf(base: TaskBase): MarkLine {
  switch (base.kind) {
    case "exact":
      return "this-line";
    case "approximate":
      return base.markLine;
    case "unknown":
      return "unknown";
  }
}
