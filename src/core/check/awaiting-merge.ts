import { commitHashOf, outputLine, runGitOutcome, stdoutOf, type GitOutcome, type GitOutcomeRunner } from "../git/run";
import type { Task } from "../model/types";
import { remembered } from "../remembered";
import type { LandingOf, LandingState } from "./landed-content";
import { recordedMark, type MarkCommits } from "./reviewed-task";
import { taskBases, type TaskBases } from "./task-base";

export type PendingQuestion = { repo: string; tasks: readonly Task[]; marks: MarkCommits; git?: GitOutcomeRunner; bases?: TaskBases };

type MergeWait = { pending: ReadonlySet<string>; unknownBranches: string[] };

type BranchState = LandingState | "deleted";

const NO_SUCH_REF_EXIT = 1;

export async function awaitingMerge({ repo, tasks, marks, git = runGitOutcome, bases = taskBases(repo, marks, git) }: PendingQuestion): Promise<MergeWait> {
  const branched = tasks.flatMap((task) => {
    const mark = recordedMark(task, marks);
    if (!mark) return [];
    const origin = marks.origins.get(task.id);
    const sameOrigin = origin?.commit === mark.commit && origin.repo === mark.repo;
    const branch = mark.branch ?? (sameOrigin ? origin.branch : undefined);
    return branch === undefined ? [] : [{ id: task.id, recordedCommit: mark.commit, branch }];
  });
  if (branched.length === 0) return { pending: new Set(), unknownBranches: [] };
  const current = lineOf(await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]));
  const branchStates = new Map<string, Promise<BranchState>>();
  const nested = await Promise.all(
    branched.map(async ({ id, recordedCommit, branch }) => {
      if (branch === current || marks.origins.get(id)?.branch === current) return [];
      const ancestry = await bases.history.ancestry(recordedCommit);
      if (ancestry === "unknown") return [{ id, branch, state: "unknown" as const }];
      if (ancestry === "ancestor") return [];
      const completeness = ancestry === "missing" ? await bases.history.cloneCompleteness() : undefined;
      if (completeness === "full") return [];
      const state = await remembered(branchStates, branch, () => branchState(repo, branch, git, bases.history.landing));
      const pendingOnlyIfShallow = state === "pending" && completeness === "unknown";
      return [{ id, branch, state: pendingOnlyIfShallow ? ("unknown" as const) : state }];
    }),
  );
  const verdicts = nested.flat();
  const pending = verdicts.filter(({ state }) => state === "pending").map(({ id }) => id);
  const unknownBranches = new Set(verdicts.filter(({ state }) => state === "unknown").map(({ branch }) => branch));
  return { pending: new Set(pending), unknownBranches: [...unknownBranches].sort() };
}

async function branchState(repo: string, branch: string, git: GitOutcomeRunner, landing: LandingOf): Promise<BranchState> {
  const lookup = await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
  const tip = commitHashOf(lineOf(lookup));
  if (tip !== null) return landing(tip);
  return lookup.status === "exited" && lookup.exitCode === NO_SUCH_REF_EXIT ? "deleted" : "unknown";
}

function lineOf(outcome: GitOutcome): string | null {
  return outputLine(stdoutOf(outcome));
}
